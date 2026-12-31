// Published photos in the wrong gallery (src/galleries.ts), moved into the
// right one by the 6-hour cron (src/index.ts).
//
// A photo's gallery is its station's, or its location's for a «Local» photo.
// It changes when a moderator moves the photo to another station of the same
// location, or between «Local» and the station (src/move.ts), and when a
// merge or a redrawn location finds the new id with a gallery of its own
// (src/merge.ts, src/locationaliases.ts). Panoramax cannot move a picture
// from one sequence to another, so the picture is sent again, from its
// largest file (put back in pictures-staging first, when only Panoramax still
// has it: largestBytes), into the right gallery, and the old one deleted first (Panoramax refuses the same file twice). The new picture has
// a new id: a moved photo has left the targets it was the main photo of, so
// no panoramax=<id> tag in OpenStreetMap should point at it any more.
//
// Only photos already in a gallery: those sent before the galleries, each
// in a one-photo set of its own, are moved by scripts/galleries.ts, which
// keeps their ids. Never a photo with an open report on Panoramax: deleting
// its picture would delete the report (src/takedown.ts).
//
// A photo hidden while it moves (a removal request in those seconds) stays
// hidden: its row keeps the old ids and the new picture is deleted, or, when
// Panoramax will not delete it, the row takes the new picture, hidden. A photo
// a moderator is blurring (src/blur.ts) is not moved, and one blurred while it
// moves keeps the blurred picture: the file sent here is the original. Small
// batches: the cron shares the 50 external requests of the Free plan.
import {
  BLURRING, BLURRING_IDS_SQL, RELOCATING, RELOCATING_IDS_SQL, PanoramaxError, VERSION_SQL, deletePicture, dropPicture, largestBytes, markRelocating, noteSending, sendToGallery, ORPHAN, type GalleryEnv, type GalleryPhoto,
} from './galleries.ts';
import { REPORTS_LIMIT, hideCopies, openReports } from './takedown.ts';
import type { TakedownEnv } from './takedown.ts';
import { EXPORT_GEN_IF_CHANGED_SQL } from './exports.ts';
import { forgetPhoto } from './placecache.ts';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
const db = (env: GalleryEnv) => env.DB as unknown as {
  prepare(sql: string): Stmt;
  batch(stmts: Stmt[]): Promise<{ meta: { changes: number } }[]>;
};

export { RELOCATE_PENDING_SQL } from './galleries.ts';

// At most 6 external requests each: the old picture (its larger file, if it had
// one; its sequence; the delete), the file and its completion, and the new
// gallery when it has none yet.
export const RELOCATE_BATCH = 2;
// last_move: the photo's latest move when it was read, so a move made while
// it is sent again stays for syncMoveTags (src/move.ts).
type Misplaced = GalleryPhoto & { panoramax_set: string; panoramax_id: string | null; last_move: number | null; version: number };

// The photos to move. Starts from the published photos (the cron runs this
// four times a day: a few thousand rows read, of the 5 million a day of D1
// Free) and reads each gallery by its key.
// reported: picture ids with an open report, left where they are (and out of
// the limit, so they never hold back the photos after them).
export async function misplacedPhotos(env: GalleryEnv, limit: number, reported: string[] = []): Promise<Misplaced[]> {
  const { results } = await db(env).prepare(
    `WITH found AS (
       SELECT p.id, p.station_id, p.evse_compact, p.kind, p.location_id, p.part, p.credit, p.taken_at, p.created_at,
              p.panoramax_set, p.panoramax_id, p.large_sha256, p.approved_at
         FROM photos p
         JOIN galleries o ON o.upload_set = p.panoramax_set
         LEFT JOIN galleries g ON g.kind = CASE WHEN p.location_id IS NULL THEN 'station' ELSE 'location' END
                              AND g.ref = COALESCE(p.location_id, p.station_id)
        WHERE p.status = 'published' AND p.origin = 'olhaoposto'
          AND (g.upload_set IS NOT o.upload_set OR p.id IN (${RELOCATING_IDS_SQL}))
          AND p.id NOT IN (${BLURRING_IDS_SQL})
          AND (p.panoramax_id IS NULL OR lower(p.panoramax_id) NOT IN (SELECT value FROM json_each(?2)))
        ORDER BY p.approved_at, p.id LIMIT ?1
     )
     SELECT f.id, f.station_id, f.evse_compact, f.kind, f.location_id, f.part, f.credit, f.taken_at, f.created_at,
            f.panoramax_set, f.panoramax_id, f.large_sha256,
            (SELECT MAX(m.id) FROM photo_moves m WHERE m.photo_id = f.id) AS last_move, ${VERSION_SQL('f.id')} AS version
       FROM found f
      ORDER BY f.approved_at, f.id`,
  ).bind(limit, JSON.stringify(reported)).all<Misplaced>();
  return results;
}

// Not being blurred, nor blurred since the row was read (its version, `?6`).
const NOT_BLURRED_SQL = `NOT EXISTS (SELECT 1 FROM import_state WHERE key = '${BLURRING}' || ?3) AND ${VERSION_SQL('?3')} = ?6`;
const blurredSince = async (env: GalleryEnv, p: { id: string; version: number }): Promise<boolean> =>
  (await db(env).prepare(
    `SELECT 1 AS x FROM photos WHERE id = ?1 AND (EXISTS (SELECT 1 FROM import_state WHERE key = ?2 || ?1) OR ${VERSION_SQL('?1')} <> ?3)`,
  ).bind(p.id, BLURRING, p.version).first()) !== null;

// Returns how many photos are now in their gallery.
export async function relocatePhotos(env: TakedownEnv & GalleryEnv, fetcher: Fetch = fetch, now = new Date()): Promise<number> {
  if (!env.PANORAMAX_TOKEN || !env.STAGING) return 0;
  // 1-row check: skip the full published-photos scan when no move/merge/alias
  // happened since the last clean run.
  const pending = await db(env).prepare(`SELECT value FROM import_state WHERE key = 'relocate_pending'`).first<{ value: string }>();
  if (!pending || pending.value === '0') return 0;
  // Panoramax is asked for its reports only when there is work.
  if (!(await misplacedPhotos(env, 1)).length) {
    // Compare-and-set: only clear if nothing bumped the counter meanwhile.
    await db(env).prepare(`UPDATE import_state SET value = '0' WHERE key = 'relocate_pending' AND value = ?`)
      .bind(pending.value).run();
    return 0;
  }
  const reports = await openReports(env, fetcher);
  // A full page may leave out the oldest reports: nothing moves until it is
  // shorter.
  if (!reports || reports.length >= REPORTS_LIMIT) return 0;
  const reported = reports.map((r) => r.picture_id?.toLowerCase()).filter((x): x is string => Boolean(x));
  const todo = await misplacedPhotos(env, RELOCATE_BATCH, reported);
  let moved = 0;
  // The original, sent and named by no row: gone, or hidden and noted for
  // dropOrphans. When D1 cannot say whether the row names it, the note written
  // before it was sent stays, and dropOrphans asks again.
  const undo = async (p: Misplaced, pictureId: string) => {
    const named = await db(env).prepare('SELECT 1 AS x FROM photos WHERE id = ? AND panoramax_id = ?').bind(p.id, pictureId).first();
    if (named) return;
    await dropPicture(env, fetcher, pictureId);
    if (await blurredSince(env, p)) await markRelocating(env, p.id);
  };
  for (const p of todo) {
    try {
      // The file first, in staging: once the old picture is gone, that is the
      // only copy (a photo whose copy cannot be stored there waits).
      const bytes = await largestBytes(env, fetcher, p, true);
      if (!bytes) continue;
      if (p.panoramax_id) {
        // Asked again just before the delete: a report filed since the read
        // above would go with the picture (ON DELETE CASCADE on Panoramax),
        // and with it the auto-hide. A photo reported meanwhile stays put.
        const now2 = await openReports(env, fetcher);
        if (!now2 || now2.length >= REPORTS_LIMIT || now2.some((r) => r.picture_id?.toLowerCase() === p.panoramax_id!.toLowerCase())) continue;
        // Blurred since, from end to end or not: the bytes read above are the
        // original's, and the picture there may be the blurred one.
        if (await blurredSince(env, p)) continue;
        await markRelocating(env, p.id);
        if (!(await deletePicture(env, fetcher, p.panoramax_id))) continue;
      }
      // Its id is ours and noted before it is sent: if this stops anywhere
      // before the row names it, dropOrphans deletes it. A blurring may have
      // ended meanwhile, and nothing else would look for the original.
      const pictureId = crypto.randomUUID();
      await noteSending(env, pictureId);
      const sent = await sendToGallery(env, fetcher, p, now, { bytes, pictureId }).catch(async (err) => {
        // In the gallery without its completion: the next run sends it again.
        if (err instanceof PanoramaxError && err.pictureId) await undo(p, err.pictureId);
        throw err;
      });
      // The same file was there already, under the id it had.
      if (sent.picture_id !== pictureId) await noteSending(env, sent.picture_id).catch(async (err) => { await undo(p, sent.picture_id); throw err; });
      // The new picture carries the tags of where the photo was when it was
      // read: nothing is left for the tag swaps of moves, merges and credits
      // made before then. One made since keeps its swap, from those tags.
      // Bump export_gen atomically in the same batch when the row updates so
      // /api/v1/photos.json always notices the new panoramax_id.
      const [res] = await db(env).batch([
        db(env).prepare(
          `UPDATE photos SET panoramax_set = ?1, panoramax_id = ?2,
                  site_tag_old = CASE WHEN station_id IS ?4 THEN NULL ELSE ?4 END,
                  author_tag_old = CASE WHEN credit IS ?5 THEN NULL ELSE ?5 END
            WHERE id = ?3 AND status = 'published' AND ${NOT_BLURRED_SQL}`,
        ).bind(sent.upload_set, sent.picture_id, p.id, p.station_id, p.credit, p.version),
        db(env).prepare(EXPORT_GEN_IF_CHANGED_SQL),
        db(env).prepare(
          `DELETE FROM import_state WHERE key = ?1 || ?2 AND EXISTS (SELECT 1 FROM photos WHERE id = ?2 AND panoramax_id = ?3)`,
        ).bind(RELOCATING, p.id, sent.picture_id),
        db(env).prepare(
          `DELETE FROM import_state WHERE key = ?1 || ?3 AND EXISTS (SELECT 1 FROM photos WHERE id = ?2 AND panoramax_id = ?3)`,
        ).bind(ORPHAN, p.id, sent.picture_id),
      ]).catch(async (err) => { await undo(p, sent.picture_id); throw err; });
      if ((res?.meta?.changes ?? 0) !== 1) {
        if (await blurredSince(env, p)) {
          // The row names the blurred picture, or will: this one, the
          // original, never, so it goes even if Panoramax refuses now. The
          // delete above may have hit the blurred one, so the photo is sent
          // again from our copy.
          await dropPicture(env, fetcher, sent.picture_id);
          await markRelocating(env, p.id);
          continue;
        }
        if (await dropPicture(env, fetcher, sent.picture_id)) continue;
        // Panoramax kept the new picture, and the old one is gone: the row
        // names the new one, so a removal deletes it and a «Keep» shows it,
        // and a hidden photo's is hidden like its old one was.
        await db(env).prepare(
          `UPDATE photos SET panoramax_set = ?, panoramax_id = ? WHERE id = ? AND panoramax_id IS ?`,
        ).bind(sent.upload_set, sent.picture_id, p.id, p.panoramax_id).run();
        await db(env).prepare('DELETE FROM import_state WHERE key IN (?, ?)').bind(RELOCATING + p.id, ORPHAN + sent.picture_id).run();
        await hideCopies(env, p.id, fetcher, now);
        continue;
      }
      // Moves up to the one it read are in the new picture's tags. One made
      // since may have been tagged on the old picture, gone by then: it goes
      // back to pending, for syncMoveTags to tag the new one.
      await db(env).prepare(
        `UPDATE photo_moves SET tags_synced_at = CASE WHEN id <= ?3 THEN COALESCE(tags_synced_at, ?1) ELSE NULL END
          WHERE photo_id = ?2`,
      ).bind(now.toISOString(), p.id, p.last_move ?? 0).run();
      // Purge cached credit, station and location memos so they do not serve
      // the deleted panoramax_id for up to PLACE_TTL (best-effort).
      await forgetPhoto(env, p.id, fetcher);
      moved++;
    } catch {
      // The next run tries again: the row still names the old picture, and
      // deleting it again is a 404, which counts as gone.
    }
  }
  return moved;
}
