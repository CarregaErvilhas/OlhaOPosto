// Moving a photo to another category or target (Docs/arquitetura.md,
// *Categorias das fotos*): the one path for the API (PATCH
// /api/v1/photos/{id}) and the MCP (move_photo), and later the moderation
// pages. Moderators only.
//
// A wrong category used to mean refusing the photo (wrong_station) and asking
// for it again. Now the moderator moves it:
//   1. A main photo of a target the photo no longer stands for leaves it (D1
//      first, so a refused write changes nothing): its
//      static links go (404, as after a removal) and the target shows in
//      «Sem foto principal» (src/mains.ts). A socket photo moved to another
//      socket of the same station stays the station's main photo.
//   2. The row changes (photos.station_id, evse_compact, kind) and the move is
//      written down (photo_moves): the decisions history, «Categoria
//      corrigida» for the author, and the Panoramax tags to retry.
//   3. A published photo becomes the main photo of a new target that has
//      none, as an approval would (src/publish.ts).
//   4. Panoramax gets the new tags (OlhaOPosto|site, OlhaOPosto|kind,
//      OlhaOPosto|location, osm|ref:EU:EVSE); what fails, the cron repeats
//      (syncMoveTags). A published photo that changes gallery (another
//      station, or between «Local» and its station) is sent into the new
//      one by the cron (src/relocate.ts); a pending one goes there when
//      approved.
// Points stay with the photo: the ranking adds up published photos, and the
// "first photo" and "30 days" rules read where the photo is now.
//
// Only within one place: the same station, or another station of the same
// location (a hub or station area, src/locations.ts). A photo of somewhere
// else is still a refusal (wrong_station). A photo moved to «Local» stays on its
// station and takes that station's location (its hub or its station area).
import { canModerate } from './moderation.ts';
import { retireLost } from './credit.ts';
import { categoryOf, columnsFor, isMovable, isPart, mainTargets, type Category, type Movable, type Part } from './categories.ts';
import { EVSE_TAG, KIND_TAG, LOCATION_TAG } from './galleries.ts';
import { SITE_TAG } from './construction.ts';
import { PANORAMAX_URL } from './photos.ts';
import { publishMain, purgeUrls, type PublishEnv } from './publish.ts';
import { PHOTO_ID } from './photopage.ts';
import { placeUrls } from './placecache.ts';
import { RELOCATE_PENDING_SQL } from './relocate.ts';
import type { SessionUser } from './auth.ts';
import { warn } from './tasks.ts';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
interface Db {
  prepare(sql: string): Stmt;
  batch(stmts: Stmt[]): Promise<unknown>;
}
const db = (env: PublishEnv) => env.DB as unknown as Db;

const MOVABLE_STATUS = ['pending', 'published', 'hidden'];
export { EVSE_TAG, KIND_TAG };
export const MOVE_TAG_BATCH = 5;

export type MoveError =
  | 'not_found' | 'forbidden' | 'bad_category' | 'bad_target' | 'ambiguous_target'
  | 'other_place' | 'unchanged' | 'stale' | 'unavailable' | 'bad_part';
export type MoveResult =
  | {
    ok: true; category: Category; station: string; socket: string | null; location: string | null; part: Part | null;
    // Static links the photo stopped serving, and the ones it now serves.
    lost: string[]; published: string[];
    // Panoramax did not take the new tags yet: the cron repeats them.
    tagsPending: boolean;
    // R2 did not delete the old copies yet: they keep serving this photo
    // until the cron deletes them (src/credit.ts).
    storageError?: boolean;
    // Becoming the main photo of the new target failed: choose it by hand.
    mainError?: boolean;
  }
  | { error: MoveError; status: number; candidates?: string[] };

interface PhotoRow {
  id: string; origin: string; status: string; station_id: string; evse_compact: string | null;
  kind: string | null; panoramax_id: string | null;
  // The photo's own location («Local») and part.
  location_id: string | null; part: string | null;
  // Its station's location (the hub, else the station area) and station area.
  st_location: string | null; st_area: string | null;
}
// Where the photo goes: its station, its socket, and for «Local» the location.
// `place` is the station's location, for the same-place rule.
interface Place { station: string; socket: string | null; location: string | null; place: string | null }

// A caller that read the photo before asking (the dissolved queue): the move
// commits only while the photo's location is still dissolved and its station
// is still at the location the caller saw (null: in none). An import may
// reactivate the location or restore the station's membership meanwhile.
export interface MoveGuard {
  station: string | null;
}

const fail = (error: MoveError, status: number, extra: { candidates?: string[] } = {}): MoveResult => ({ error, status, ...extra });

// Where the photo goes: a station for posto and chapa, a socket (compact EVSE
// code, with or without the *) for tomada. A code the NAP repeats on several
// stations is resolved to the photo's own station or one of its location.
async function resolve(env: PublishEnv, category: Movable, target: string, from: PhotoRow): Promise<Place | MoveError | string[]> {
  const t = target.trim();
  if (category === 'local') {
    // The location of the photo's own station: its hub or its station area.
    if (t !== from.st_location && t !== from.st_area) return 'other_place';
    const l = await db(env).prepare(`SELECT id FROM locations WHERE id = ? AND status = 'active'`).bind(t).first<{ id: string }>();
    return l ? { station: from.station_id, socket: null, location: l.id, place: from.st_location } : 'bad_target';
  }
  if (category !== 'tomada') {
    const s = await db(env).prepare('SELECT id, location_id FROM stations WHERE id = ?').bind(t)
      .first<{ id: string; location_id: string | null }>();
    return s ? { station: s.id, socket: null, location: null, place: s.location_id } : 'bad_target';
  }
  const compact = t.replace(/\*/g, '').toUpperCase();
  const { results } = await db(env).prepare(
    `SELECT e.station_id, e.evse_compact, s.location_id FROM evses e JOIN stations s ON s.id = e.station_id
      WHERE e.evse_compact = ? ORDER BY e.station_id`,
  ).bind(compact).all<{ station_id: string; evse_compact: string; location_id: string | null }>();
  if (!results.length) return 'bad_target';
  const near = results.filter((r) => r.station_id === from.station_id)
    .concat(results.filter((r) => r.station_id !== from.station_id && from.st_location && r.location_id === from.st_location));
  const pick = near.length ? near : results;
  if (pick.length > 1 && !(near.length && near[0].station_id === from.station_id)) return pick.map((r) => r.station_id);
  return { station: pick[0].station_id, socket: pick[0].evse_compact, location: null, place: pick[0].location_id };
}

export async function movePhoto(
  env: PublishEnv, user: SessionUser, id: string, input: { category?: unknown; target?: unknown; part?: unknown },
  fetcher: Fetch = fetch, now = new Date(), guard?: MoveGuard,
  // `notMain`: only a photo that is no main photo (a flag's move, which asks
  // for no successor). Checked in the write, like the main photos read below.
  opts: { notMain?: boolean } = {},
): Promise<MoveResult> {
  if (!canModerate(user.role)) return fail('forbidden', 403);
  if (!PHOTO_ID.test(id)) return fail('not_found', 404);
  const photo = await db(env).prepare(
    `SELECT p.id, p.origin, p.status, p.station_id, p.evse_compact, p.kind, p.panoramax_id, p.location_id, p.part,
            s.location_id AS st_location, s.area_id AS st_area
       FROM photos p JOIN stations s ON s.id = p.station_id WHERE p.id = ?`,
  ).bind(id).first<PhotoRow>();
  if (!photo || photo.origin !== 'olhaoposto' || !MOVABLE_STATUS.includes(photo.status)) return fail('not_found', 404);
  if (!isMovable(input.category)) return fail('bad_category', 400);
  const category = input.category;
  // «Local» takes a part (the overview when none is given).
  if (input.part != null && (category !== 'local' || !isPart(input.part))) return fail('bad_part', 400);
  const part: Part | null = category === 'local' ? (isPart(input.part) ? input.part : 'overview') : null;
  // Without a target the photo stays where it is: a plate taken for a
  // station photo, a station photo for a plate. A socket needs its code; a
  // location photo goes to its station's location (the hub, else the area).
  const target = typeof input.target === 'string' && input.target.trim()
    ? input.target
    : category === 'tomada' ? photo.evse_compact ?? ''
    // (a dissolved location's photo goes to where its station is now)
    : category === 'local'
      ? (photo.location_id && (photo.location_id === photo.st_location || photo.location_id === photo.st_area)
        ? photo.location_id : photo.st_location ?? '')
    : photo.station_id;
  if (!target || target.length > 80) return fail(category === 'local' ? 'other_place' : 'bad_target', 400);
  const place = await resolve(env, category, target, photo);
  if (Array.isArray(place)) return fail('ambiguous_target', 409, { candidates: place });
  if (typeof place === 'string') return fail(place, 400);
  if (place.station !== photo.station_id && !(photo.st_location && place.place === photo.st_location)) {
    return fail('other_place', 400);
  }
  const to = { station_id: place.station, ...columnsFor(category, place.socket, place.location, part) };
  const fromCategory = categoryOf(photo);
  if (to.station_id === photo.station_id && to.evse_compact === photo.evse_compact && to.kind === (photo.kind ?? 'photo')
    && to.location_id === photo.location_id && to.part === photo.part) {
    return fail('unchanged', 409);
  }

  // 1. The main photos it leaves. Never a dissolved location's: its static
  // link keeps the last main photo it had, since the link never changes, and
  // nothing else can become its main photo (src/publish.ts).
  const keep = photo.status === 'published' ? mainTargets(to) : [];
  const { results: live } = await db(env).prepare(
    `SELECT sel.target, l.status IS 'dissolved' AS dissolved FROM selections sel LEFT JOIN locations l ON l.id = sel.target
      WHERE sel.photo_id = ? AND sel.lost_at IS NULL`,
  ).bind(id).all<{ target: string; dissolved: number }>();
  if (opts.notMain && live.length) return fail('stale', 409);
  const lost = live.filter((r) => !r.dissolved).map((r) => r.target).filter((t) => !keep.includes(t));
  const nowIso = now.toISOString();
  // The guard is checked in the same write, not by the caller: both lookups
  // are primary keys.
  const guardSql = guard
    ? ' AND EXISTS (SELECT 1 FROM locations gl WHERE gl.id = photos.location_id AND gl.status = ?)' +
      ' AND (SELECT COALESCE(gs.location_id, gs.area_id) FROM stations gs WHERE gs.id = photos.station_id) IS ?'
    : '';
  const guardArgs = guard ? ['dissolved', guard.station] : [];
  // No main photo the read did not see: one chosen meanwhile (a moderator, an
  // approval) would keep a link the photo no longer stands for. The move is
  // `stale` and nothing changes; selections_photo makes it an index lookup.
  const mainsSql = ` AND NOT EXISTS (SELECT 1 FROM selections ms WHERE ms.photo_id = photos.id AND ms.lost_at IS NULL${
    live.length ? ` AND ms.target NOT IN (${live.map(() => '?').join(', ')})` : ''})`;
  const mainsArgs = live.map((r) => r.target);

  // 2. D1 first, in one transaction: the row, the lost selections and the
  // move. When D1 refuses (the daily write limit of the Free plan) nothing
  // has changed anywhere yet.
  // The row moves only from where it was read, and the history row only with
  // it (changes() of the UPDATE just before): two moves sent together, or one
  // sent twice, leave one move and one history entry; the other is told
  // `unchanged`.
  let moved: number;
  try {
    const res = await db(env).batch([
      db(env).prepare(
        `UPDATE photos SET station_id = ?, evse_compact = ?, kind = ?, location_id = ?, part = ?
          WHERE id = ? AND station_id IS ? AND evse_compact IS ? AND kind IS ? AND location_id IS ? AND part IS ?${guardSql}${mainsSql}`,
      ).bind(to.station_id, to.evse_compact, to.kind, to.location_id, to.part,
        id, photo.station_id, photo.evse_compact, photo.kind, photo.location_id, photo.part, ...guardArgs, ...mainsArgs),
      db(env).prepare(
        `INSERT INTO photo_moves (photo_id, from_category, from_station, from_socket, from_location,
                                  to_category, to_station, to_socket, to_location, moved_by, moved_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1`,
      ).bind(id, fromCategory, photo.station_id, photo.evse_compact, photo.location_id,
        category, to.station_id, to.evse_compact, to.location_id, user.id, nowIso),
      // Right after the history row, in one statement: changes() is still the
      // INSERT's, so the selections go only with this move, never with a
      // concurrent one that has the same photo, moderator and timestamp.
      ...(lost.length ? [db(env).prepare(
        // credit_pending = 1 is the cleanup lease (src/credit.ts): no new
        // main photo takes the target until its old copies are gone.
        `UPDATE selections SET lost_at = ?, published_at = NULL, credit_pending = 1, cleanup_at = NULL, cleanup_by = NULL
          WHERE photo_id = ? AND lost_at IS NULL AND target IN (${lost.map(() => '?').join(', ')}) AND changes() = 1`,
      ).bind(nowIso, id, ...lost)] : []),
      ...(photo.station_id !== to.station_id || photo.location_id !== to.location_id
        ? [db(env).prepare(RELOCATE_PENDING_SQL)]
        : []),
    ]);
    moved = (res as { meta?: { changes?: number } }[])[0]?.meta?.changes ?? 0;
  } catch {
    return fail('unavailable', 503);
  }
  if (moved !== 1) {
    // Another move may have taken the row since it was read. Only a repeat
    // whose requested placement is already there is `unchanged`; a loser is
    // a conflict, not a success.
    const cur = await db(env).prepare(
      `SELECT station_id, evse_compact, kind, location_id, part FROM photos WHERE id = ?`,
    ).bind(id).first<Pick<PhotoRow, 'station_id' | 'evse_compact' | 'kind' | 'location_id' | 'part'>>();
    const same = cur && cur.station_id === to.station_id && cur.evse_compact === to.evse_compact
      && (cur.kind ?? 'photo') === to.kind && cur.location_id === to.location_id && cur.part === to.part;
    return fail(same ? 'unchanged' : 'stale', 409);
  }
  // Then the copies, under the lease taken above: deleted and purged (or the
  // purge queued), tried twice, and what still fails the cron repeats. Until
  // then the target is in «Sem foto principal» while its old copies still show
  // this (real) photo.
  const storageError = lost.length > 0 && !(await retireLost(env, id, lost, nowIso, fetcher, now).catch((e) => {
    warn(`move: clean up the copies of ${id}`)(e);
    return false;
  }));

  // 3. A new main photo where the new target has none.
  let mainError = false;
  const published = photo.status === 'published'
    ? await publishMain(env, id, user.id, fetcher, now).catch((): string[] => { mainError = true; return []; })
    : [];

  // A published photo: the cached JSON of the places it left goes too
  // (src/placecache.ts); publishMain above did its new places.
  if (photo.status === 'published') {
    const left = { photos: [id], stations: [photo.station_id], locations: [photo.location_id, photo.st_location, photo.st_area] };
    await purgeUrls(env, placeUrls(left), fetcher).catch(() => false);
  }

  // 4. Panoramax.
  await syncMoveTags(env, fetcher, id).catch(() => 0);
  const pending = await db(env).prepare('SELECT 1 AS n FROM photo_moves WHERE photo_id = ? AND tags_synced_at IS NULL LIMIT 1')
    .bind(id).first<{ n: number }>().catch(() => null);
  const tagsPending = pending !== null;
  return {
    ok: true, category, station: to.station_id, socket: to.evse_compact, location: to.location_id, part: to.part,
    lost, published, tagsPending,
    ...(storageError ? { storageError } : {}), ...(mainError ? { mainError } : {}),
  };
}

interface MoveRow {
  id: number; photo_id: string; panoramax_id: string | null; status: string;
  from_category: string; from_station: string; from_socket: string | null; from_location: string | null;
  to_category: string; to_station: string; to_socket: string | null; to_location: string | null;
}

// The Panoramax tags of the moves not tagged yet, oldest first: all of them
// for the cron, or one photo's right after its move. Deleting the new value
// before adding it makes a repeat harmless (Panoramax refuses a duplicate
// tag), and a second move of the same photo replays in order. Returns how
// many moves are now tagged.
export async function syncMoveTags(env: PublishEnv, fetcher: Fetch = fetch, photoId?: string): Promise<number> {
  const d = db(env);
  // Nothing left to tag on Panoramax. Starts from the pending moves (a
  // partial index, a handful of rows), never from the photos table: the cron
  // runs this all day and D1 Free counts every row read (Docs/cloudflare.md).
  await d.prepare(
    `UPDATE photo_moves SET tags_synced_at = moved_at WHERE tags_synced_at IS NULL
        AND EXISTS (SELECT 1 FROM photos p WHERE p.id = photo_moves.photo_id
                     AND (p.panoramax_id IS NULL OR p.status IN ('failed', 'removed')))`,
  ).run();
  if (!env.PANORAMAX_TOKEN) return 0;
  const { results } = await d.prepare(
    `SELECT m.id, m.photo_id, p.panoramax_id, p.status, m.from_category, m.from_station, m.from_socket, m.from_location,
            m.to_category, m.to_station, m.to_socket, m.to_location
       FROM photo_moves m JOIN photos p ON p.id = m.photo_id
      WHERE m.tags_synced_at IS NULL ${photoId ? 'AND m.photo_id = ?' : ''}
      ORDER BY m.moved_at, m.id LIMIT ?`,
  ).bind(...(photoId ? [photoId] : []), MOVE_TAG_BATCH).all<MoveRow>();
  const base = env.PANORAMAX_URL ?? PANORAMAX_URL;
  const blocked = new Set<string>();
  let done = 0;
  for (const m of results) {
    // A photo's later move waits for its earlier one.
    if (blocked.has(m.photo_id) || !m.panoramax_id) continue;
    const r = await fetcher(`${base}/api/pictures/${encodeURIComponent(m.panoramax_id)}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${env.PANORAMAX_TOKEN}`, 'user-agent': 'OlhaOPosto', 'content-type': 'application/json' },
      body: JSON.stringify({ semantics: await moveSemantics(env, m) }),
    }).catch(() => null);
    // 404: the picture is gone, nothing left to tag.
    if (r && (r.ok || r.status === 404)) {
      // Only while the photo still has the picture tagged: one the relocation
      // replaced meanwhile (src/relocate.ts) needs these tags on the new one.
      const res = await d.prepare(
        `UPDATE photo_moves SET tags_synced_at = ? WHERE id = ?
           AND EXISTS (SELECT 1 FROM photos WHERE id = photo_moves.photo_id AND panoramax_id = ?)`,
      ).bind(new Date().toISOString(), m.id, m.panoramax_id).run();
      if (res.meta.changes === 1) done++;
      // A later move of this photo waits for this one, on the next run.
      else blocked.add(m.photo_id);
    } else {
      blocked.add(m.photo_id);
    }
  }
  return done;
}

// The tag changes of one move. The EVSE tag carries the code as the NAP
// publishes it (PT*EDP*E*LSB*90050*01), read from `evses`.
async function moveSemantics(env: PublishEnv, m: MoveRow): Promise<{ action: 'add' | 'delete'; key: string; value: string }[]> {
  const evse = async (station: string, compact: string | null) => compact
    ? (await db(env).prepare('SELECT evse_id FROM evses WHERE station_id = ? AND evse_compact = ? LIMIT 1')
      .bind(station, compact).first<{ evse_id: string | null }>())?.evse_id ?? null
    : null;
  const out: { action: 'add' | 'delete'; key: string; value: string }[] = [];
  const swap = (key: string, from: string | null, to: string | null) => {
    if (from === to) return;
    if (from) out.push({ action: 'delete', key, value: from });
    if (to) out.push({ action: 'delete', key, value: to }, { action: 'add', key, value: to });
  };
  swap(SITE_TAG, m.from_station, m.to_station);
  swap(KIND_TAG, m.from_category === 'chapa' ? 'plate' : null, m.to_category === 'chapa' ? 'plate' : null);
  swap(LOCATION_TAG, m.from_location, m.to_location);
  swap(EVSE_TAG, await evse(m.from_station, m.from_socket), await evse(m.to_station, m.to_socket));
  return out;
}
