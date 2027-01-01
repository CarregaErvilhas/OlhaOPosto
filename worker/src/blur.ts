// Blurring a photo that is already published (Docs/arquitetura.md, *Moderação*):
// a number plate or a face the sender and the moderator missed, or one a
// removal request points at. The moderator marks the areas on the photo, the
// browser makes the files again with them hidden (public/blur.js, with the same
// editor as the upload page, public/zones.js), and this replaces the photo
// everywhere, keeping its id, its credit, its points and its links.
//
// The original is in four places: Panoramax, the static links in pictures.*,
// the edge cache in front of both, and pictures-staging. Panoramax cannot
// change the file of a picture, so the picture is deleted and sent again with
// the same id (panoramax=<id> tags in OpenStreetMap point at it). Its files go
// in a background job a few seconds later, so this cannot all happen in one
// request:
//
//   POST        the checks, the new files under blurring/, and one row in
//               import_state (BLURRING in src/galleries.ts): from here on it
//               ends by itself;
//   finishBlur  one step at a time, each safe to repeat, called by the page
//               every few seconds and by the hourly cron (finishBlurs):
//     hide      hides our copies, as a removal request does, then deletes the
//               picture on Panoramax;
//     send      once Panoramax has no file left to delete: the new files into
//               pictures-staging, the picture into its gallery, and the photo
//               published again;
//     publish   its static links, and one last purge.
//
// Whatever fails, the photo stays hidden with its row, and the next run goes
// on from that step: the original is never public again. The files it sends are
// always the ones under blurring/, which only this module writes, never
// Panoramax's (largestBytes), which until `hide` is done is the original.
import { jpegSize } from '../public/jpeg.js';
import { currentUser, page, sameOrigin, type SessionUser } from './auth.ts';
import { EXPORT_GEN_IF_CHANGED_SQL } from './exports.ts';
import {
  BLURRING, HELD_SQL, LEASE_MS, RELOCATING, VERSION_SQL, bounded, deletesPending, dropPicture, fullKey, incomingKey, largeKey, leftoversGone, removeFromPanoramax,
  sendToGallery, stagedKeys, type GalleryPhoto,
} from './galleries.ts';
import { canModerate, STAGING_PREFIX } from './moderation.ts';
import { blurPath, inboxPath, modLabels, modNav, placePhotosPath } from './modnav.ts';
import { BRAND, PANORAMAX_URL, accountPath, esc, layout, photoPath, type Lang } from './pages.ts';
import { MAX_BODY, oldFiles, readCappedBody, readSizes, sameShape, sentLarge, type PhotoEnv } from './photos.ts';
import { pictureUrls, publishMain, purgeUrls, queuePurge, unsettledMain } from './publish.ts';
import { REPORTS_LIMIT, hideCopies, openReports, reportList, type Report, type TakedownEnv } from './takedown.ts';
import { warn } from './tasks.ts';
import { searchMessages, zoneStage, zoomHint, zoomMessages } from './upload.ts';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
const db = (env: { DB: unknown }) => env.DB as unknown as {
  prepare(sql: string): Stmt;
  batch(stmts: Stmt[]): Promise<{ meta?: { changes?: number } }[]>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// The new files wait here, apart from pictures-staging's own copies, which stay
// the original until Panoramax no longer has it: giving up before that leaves
// everything as it was.
export const BLURRED = 'blurring/';
type File = 'full' | 'main' | 'thumb' | 'large';
const blurredKey = (photoId: string, run: string, file: File) => `${BLURRED}${photoId}/${run}-${file}.jpg`;
const FILES = ['full', 'main', 'thumb'] as const;

// The row in import_state, as JSON.
interface Job {
  // Names the files of this blurring, and tells it from a later one.
  run: string;
  step: 'hide' | 'send' | 'publish';
  user: string;
  // The picture's id on Panoramax, to send the new one with.
  pic: string | null;
  // sha256 of the file up to 4096 px, when there is one.
  large: string | null;
  // The removal requests the moderator had in front of them.
  seen: string[];
  issue: string | null;
  // Until when a run holds it (ms), and when it was last tried.
  lease: number;
  tried: number;
  // Since when it waits for Panoramax to delete the old files (ms).
  since: number;
}
// Another picture's delete job can be stuck on Panoramax for as long as it
// likes: after this, the photo goes back with a new id, which no job can touch.
const KEEP_ID_MS = 30 * 60_000;

type Row = GalleryPhoto & {
  status: string;
  panoramax_set: string | null;
  panoramax_id: string | null;
  station_name: string | null;
  last_move: number | null;
  job: string | null;
  // The last time it was blurred, 0 when never: files made from an earlier
  // version would show again what was hidden since.
  version: number;
};
const read = (env: { DB: unknown }, id: string) => db(env).prepare(
  `SELECT p.id, p.station_id, p.evse_compact, p.kind, p.location_id, p.part, p.credit, p.taken_at, p.created_at, p.status,
          p.panoramax_set, p.panoramax_id, s.name AS station_name,
          (SELECT MAX(m.id) FROM photo_moves m WHERE m.photo_id = p.id) AS last_move,
          (SELECT i.value FROM import_state i WHERE i.key = ?2 || p.id) AS job,
          ${VERSION_SQL('p.id')} AS version
     FROM photos p LEFT JOIN stations s ON s.id = p.station_id
    WHERE p.id = ?1 AND p.origin = 'olhaoposto' AND p.status IN ('published', 'hidden', 'removed')`,
).bind(id, BLURRING).first<Row>();

// Closed until the original can really go: without the purge the edge would
// keep serving it for up to 30 days.
export const blurOpen = (env: TakedownEnv) =>
  Boolean(env.PANORAMAX_TOKEN && env.STAGING && env.PICTURES && env.CF_ZONE_ID && env.CF_CACHE_PURGE_TOKEN);

const reportsOf = (reports: Report[], pictureId: string | null) =>
  reports.filter((r) => pictureId && r.picture_id?.toLowerCase() === pictureId.toLowerCase());

// --- Going on ------------------------------------------------------------------

// working: not there yet, ask again. done: public, blurred. report: a removal
// request the moderator had not seen came in, so the photo waits, hidden, for a
// decision: the original when it came before anything was replaced, the blurred
// one when it came just before the links. gone: removed meanwhile.
export type BlurState = 'working' | 'done' | 'report' | 'gone';

// Only over the value read: a run that lost its turn writes nothing.
async function swap(env: TakedownEnv, id: string, from: string, job: Job): Promise<string | null> {
  const value = JSON.stringify(job);
  const r = await db(env).prepare('UPDATE import_state SET value = ?1 WHERE key = ?2 AND value = ?3').bind(value, BLURRING + id, from).run();
  return r.meta.changes > 0 ? value : null;
}

async function drop(env: TakedownEnv, id: string, held: string, run: string): Promise<void> {
  await db(env).prepare('DELETE FROM import_state WHERE key = ? AND value = ?').bind(BLURRING + id, held).run();
  await env.STAGING!.delete([...FILES, 'large' as const].map((f) => blurredKey(id, run, f))).catch(warn(`blur: delete the files of ${id}`));
}

// One step. next: done, go on with the one after. deleting: Panoramax still has
// files to delete, worth asking again in a few seconds.
// Its requests to Panoramax end long before its lease (LEASE_MS), so a run held
// up never deletes what the next one sent.
async function step(env: TakedownEnv, id: string, fetch: Fetch, now: Date): Promise<BlurState | 'next' | 'deleting'> {
  const { fetcher, unsure } = bounded(fetch);
  const row = await read(env, id);
  if (!row) return 'gone';
  if (!row.job) return row.status === 'published' ? 'done' : row.status === 'hidden' ? 'report' : 'gone';
  const job = JSON.parse(row.job) as Job;
  if (job.lease > now.getTime()) return 'working';
  const mine: Job = { ...job, lease: now.getTime() + LEASE_MS, tried: now.getTime() };
  const held = await swap(env, id, row.job, mine);
  if (!held) return 'working';
  // Given back with the lease off, for the next run. Not when Panoramax may
  // still be deleting or sending for this one: the lease runs out first.
  const wait = async (): Promise<BlurState> => {
    if (!unsure()) await swap(env, id, held, { ...mine, lease: 0 });
    return 'working';
  };
  const next = async (to: Partial<Job>): Promise<'next' | 'working'> =>
    (await swap(env, id, held, { ...mine, ...to, lease: 0 })) ? 'next' : 'working';
  try {
    if (row.status === 'removed') {
      // The removal may not have seen what was being sent just then.
      if (job.step !== 'hide' && !(await leftoversGone(env, fetcher, row))) return await wait();
      await env.STAGING!.delete(stagedKeys(id));
      await drop(env, id, held, job.run);
      return 'gone';
    }
    if (job.step === 'publish') {
      if (row.status === 'published') return await publish(env, row, mine, held, fetcher, now);
      // A request hid it since: what is hidden is the blurred photo already.
      // The original a move left in the gallery goes all the same: nothing
      // looks for it once the job is gone.
      if (!(await leftoversGone(env, fetcher, row, { keep: row.panoramax_id }))) return await wait();
      await drop(env, id, held, job.run);
      return 'report';
    }
    if (job.step === 'hide' || row.status === 'published') {
      // The exports are ours and private to rebuild; the rest is the original
      // still public somewhere, so nothing goes on without it.
      if ((await hideCopies(env, id, fetcher, now)).some((f) => f !== 'exports')) return await wait();
      // Deleting the picture deletes the requests on it: one nobody read stops
      // here, before anything was replaced. None can come in after this read:
      // the form files none while the job is here (holdPhoto).
      const open = await openReports(env, fetcher);
      if (!open || open.length >= REPORTS_LIMIT) return await wait();
      if (reportsOf(open, row.panoramax_id).some((r) => !job.seen.includes(r.id))) {
        await drop(env, id, held, job.run);
        return 'report';
      }
      // Also a copy that a move between galleries left halfway (src/relocate.ts).
      if (!(await removeFromPanoramax(env, fetcher, row)) || !(await leftoversGone(env, fetcher, row))) return await wait();
      return await next({ step: 'send', since: now.getTime() });
    }
    const pending = await deletesPending(env, fetcher);
    const keepId = now.getTime() - mine.since < KEEP_ID_MS;
    if (pending && keepId) {
      await wait();
      return 'deleting';
    }
    return await send(env, row, mine, held, { pending, keepId }, fetcher, now) ? 'next' : await wait();
  } catch (err) {
    warn(`blur: ${job.step} ${id}`)(err);
    return wait().catch(() => 'working' as const);
  }
}

// The new files in, and the photo public again. False: not this time.
async function send(
  env: TakedownEnv, row: Row, job: Job, held: string, { pending, keepId }: { pending: boolean; keepId: boolean }, fetcher: Fetch, now: Date,
): Promise<boolean> {
  const { id } = row;
  const staging = env.STAGING!;
  const file = async (name: File) => {
    const obj = await staging.get(blurredKey(id, job.run, name));
    if (!obj) throw new Error(`${name} missing`);
    return new Uint8Array(await obj.arrayBuffer());
  };
  const full = await file('full');
  const large = job.large ? await file('large') : null;
  const copies: [string, Uint8Array][] = [
    [fullKey(id), full], [`${id}/main.jpg`, await file('main')], [`${id}/thumb.jpg`, await file('thumb')], ...(large ? [[largeKey(id), large] as [string, Uint8Array]] : []),
  ];
  // Only over what was there while the job was still ours: a run held up for
  // longer than its lease must not write over the files of a later blurring,
  // which hides more. The order matters: the files first, the job after.
  const etags = await Promise.all(copies.map(async ([key]) => (await staging.head(key))?.etag));
  const ours = async () => (await db(env).prepare('SELECT 1 AS x FROM import_state WHERE key = ? AND value = ?').bind(BLURRING + id, held).first()) !== null;
  if (!(await ours())) return false;
  for (const [i, [key, bytes]] of copies.entries()) {
    const etag = etags[i];
    const put = await staging.put(key, bytes, {
      httpMetadata: { contentType: 'image/jpeg' }, onlyIf: etag ? { etagMatches: etag } : { etagDoesNotMatch: '*' },
    });
    if (put === null) throw new Error(`${key} changed meanwhile`);
  }
  if (!large) await staging.delete(largeKey(id));

  const sendAs = (pictureId?: string) => sendToGallery(env, fetcher, row, now, { bytes: large ?? full, pictureId });
  // Asked again before each send: by now a later blurring may be under way.
  if (!(await ours())) return false;
  const sent = pending || !job.pic ? await sendAs()
    : await sendAs(job.pic).catch(async (err) => { if (keepId || !(await ours())) throw err; return sendAs(); });
  const value = JSON.stringify({ ...job, step: 'publish', lease: 0 } satisfies Job);
  const at = now.toISOString();
  const [res] = await db(env).batch([
    // The tags sent are those of the row as it was read: a merge or a new
    // credit since then swaps them later, as after a move (src/relocate.ts).
    // full_sha256 stays the original's: sending that file again is still a
    // duplicate.
    db(env).prepare(
      `UPDATE photos SET status = 'published', panoramax_set = ?1, panoramax_id = ?2, large_sha256 = ?3,
              site_tag_old = CASE WHEN station_id IS ?4 THEN NULL ELSE ?4 END,
              author_tag_old = CASE WHEN credit IS ?5 THEN NULL ELSE ?5 END
        WHERE id = ?6 AND status = 'hidden' AND EXISTS (SELECT 1 FROM import_state WHERE key = ?7 AND value = ?8)`,
    ).bind(sent.upload_set, sent.picture_id, job.large, row.station_id, row.credit, id, BLURRING + id, held),
    db(env).prepare(EXPORT_GEN_IF_CHANGED_SQL),
    db(env).prepare(
      `INSERT INTO moderation_log (kind, subject, place, decision, detail, decided_by, decided_at)
       SELECT ?1, ?2, ?3, 'blurred', ?4, ?5, ?6 WHERE changes() > 0`,
    ).bind(job.seen.length ? 'takedown' : 'photo', id, row.location_id ?? row.station_id, job.issue, job.user, at),
    db(env).prepare('UPDATE import_state SET value = ?1 WHERE key = ?2 AND value = ?3 AND changes() > 0').bind(value, BLURRING + id, held),
    // It is in its gallery now, whatever a move had left to do.
    db(env).prepare('DELETE FROM import_state WHERE key = ? AND changes() > 0').bind(RELOCATING + id),
  ]);
  if ((res?.meta?.changes ?? 0) === 0) {
    // Removed while it was being sent. Or this run took longer than its lease
    // and another went on with the same job: Panoramax answers the same file
    // with the same picture, so what was sent is that run's too, or is the one
    // the photo has by now.
    const latest = await read(env, id);
    const theirs = latest?.job && latest.job !== held && (JSON.parse(latest.job) as Job).run === job.run;
    const named = latest?.panoramax_id === sent.picture_id && (latest.status === 'published' || (latest.status === 'hidden' && !latest.job));
    if (latest?.status === 'removed' || !(theirs || named)) await dropPicture(env, fetcher, sent.picture_id);
    return false;
  }
  await db(env).prepare(
    `UPDATE photo_moves SET tags_synced_at = CASE WHEN id <= ?3 THEN COALESCE(tags_synced_at, ?1) ELSE NULL END
      WHERE photo_id = ?2`,
  ).bind(at, id, row.last_move ?? 0).run();
  return true;
}

// The static links it had (only those still without a main photo: another one
// chosen meanwhile stays), and what the edge may have kept in the seconds
// between the first purge and the end of the original.
async function publish(env: TakedownEnv, row: Row, job: Job, held: string, fetcher: Fetch, now: Date): Promise<BlurState> {
  // Only the picture the row names: a move cut short may have left the
  // original in the gallery, and completing ours took it along.
  if (!(await leftoversGone(env, fetcher, row, { keep: row.panoramax_id }))) throw new Error('pictures left in the gallery');
  await publishMain(env, row.id, job.user, fetcher, now);
  // Another run is at a link of this photo (a choice of it as main photo, or
  // the cleanup of one that failed), which publishMain leaves alone. Should it
  // fail, only this job brings the link back.
  if (await unsettledMain(env, row.id, now)) throw new Error('a static link is still being written');
  const { results } = await db(env).prepare('SELECT target FROM selections WHERE photo_id = ? AND lost_at IS NULL').bind(row.id).all<{ target: string }>();
  const pictures = [...new Set([job.pic, row.panoramax_id])].filter((x) => x !== null)
    .map((x) => `${PANORAMAX_URL}/api/pictures/${encodeURIComponent(x)}`);
  const urls = [...results.flatMap((r) => pictureUrls(r.target)), ...pictures.flatMap((x) => [`${x}/hd.jpg`, `${x}/sd.jpg`, `${x}/thumb.jpg`])];
  if (!(await purgeUrls(env, urls, fetcher))) await queuePurge(env, urls, now);
  await drop(env, row.id, held, job.run);
  return 'done';
}

// Up to `steps` steps. One per request of the page: each has the size of an
// approval, and the Free plan gives a request 10 ms of CPU.
export async function finishBlur(env: TakedownEnv, id: string, fetcher: Fetch = fetch, now = new Date(), steps = 1): Promise<BlurState> {
  const started = Date.now();
  for (let left = steps; left > 0; left--) {
    // The time of this step: its lease counts from here.
    const r = await step(env, id, fetcher, new Date(now.getTime() + Date.now() - started));
    if (r === 'deleting') return 'working';
    if (r !== 'next') return r;
  }
  return 'working';
}

// The hourly cron: a blurring whose page was closed, or that failed. One per
// run, the one tried longest ago, so one that keeps failing holds back no
// other. Reads one range of keys when there is nothing to do. It waits a few
// seconds for Panoramax's jobs: waiting is not CPU time. Two steps at most: all
// three are 37 queries, and the Free plan gives the run 50, shared with the
// tasks before it. A page closed after the first is what it usually finds.
const CRON_STEPS = 2;
const CRON_WAITS = 3;
const CRON_WAIT_MS = 5000;
export async function finishBlurs(
  env: TakedownEnv, fetcher: Fetch = fetch, now = new Date(), sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
): Promise<number> {
  if (!blurOpen(env)) return 0;
  const { results } = await db(env).prepare(
    `SELECT key, value FROM import_state WHERE key >= '${BLURRING}' AND key < 'blurring;'`,
  ).all<{ key: string; value: string }>();
  // One that a page holds right now is not waiting for this.
  const [first] = results.map((r) => ({ id: r.key.slice(BLURRING.length), job: JSON.parse(r.value) as Job }))
    .filter((x) => x.job.lease <= now.getTime()).sort((a, b) => a.job.tried - b.job.tried);
  if (!first) return 0;
  const started = Date.now();
  for (let steps = 0, waits = 0; steps < CRON_STEPS && waits <= CRON_WAITS;) {
    // The time of this step, after the waits: its lease counts from here.
    const r = await step(env, first.id, fetcher, new Date(now.getTime() + Date.now() - started));
    if (r === 'next') steps++;
    else if (r === 'deleting') {
      if (++waits <= CRON_WAITS) await sleep(CRON_WAIT_MS);
    } else if (r === 'working') break;
    else return 1;
  }
  console.warn(`blur: ${first.id} is not finished; it stays hidden and the next run goes on`);
  return 0;
}

// Files under blurring/ that no row names: a POST that died before writing it.
export async function sweepBlurred(env: Pick<PhotoEnv, 'DB' | 'STAGING'>, now = new Date()): Promise<number> {
  if (!env.STAGING) return 0;
  let swept = 0;
  for await (const old of oldFiles(env.STAGING, BLURRED, now)) {
    const { results } = await db(env).prepare(
      `SELECT value FROM import_state WHERE key >= '${BLURRING}' AND key < 'blurring;'`,
    ).all<{ value: string }>();
    const runs = results.map((r) => (JSON.parse(r.value) as Job).run);
    const dead = old.filter((k) => !runs.some((run) => k.includes(`/${run}-`)));
    if (dead.length) await env.STAGING.delete(dead);
    swept += dead.length;
  }
  return swept;
}

// --- The two POSTs ---------------------------------------------------------------

const reply = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

async function moderatorOf(request: Request, env: TakedownEnv): Promise<SessionUser | Response> {
  if (!sameOrigin(request)) return reply(403, { error: 'forbidden' });
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return reply(401, { error: 'login' });
  return canModerate(user.role) ? user : reply(403, { error: 'forbidden' });
}

// POST /admin/desfocar/{id}: the three sizes as multipart (full, main, thumb),
// `large` with what /api/v1/photos/large answered, `reports`, the ids of the
// removal requests the page showed, as JSON, and `version`, the one of the
// photo it opened. Answers { state }.
export async function blurPhoto(request: Request, env: TakedownEnv, id: string, fetcher: Fetch = fetch, now = new Date()): Promise<Response> {
  const started = Date.now();
  const user = await moderatorOf(request, env);
  if (user instanceof Response) return user;
  if (!blurOpen(env)) return reply(503, { error: 'closed' });
  if (!UUID.test(id)) return reply(404, { error: 'gone' });
  const body = await readCappedBody(request, MAX_BODY);
  if (body === null) return reply(413, { error: 'too_large' });
  let form: FormData;
  try {
    form = await new Response(body, { headers: request.headers }).formData();
  } catch {
    return reply(400, { error: 'bad_form' });
  }
  const row = await read(env, id);
  if (!row || row.status === 'removed') return reply(404, { error: 'gone' });
  if (row.job) return reply(409, { error: 'busy' });
  if (form.get('version') !== String(row.version)) return reply(409, { error: 'changed' });
  const got = await readSizes(form);
  if ('error' in got) return reply(got.status, { error: got.error });
  const staging = env.STAGING!;
  // The same photo, as far as can be told here: the page made these files from it.
  const old = await staging.get(`${id}/main.jpg`);
  const shape = old ? jpegSize(new Uint8Array(await old.arrayBuffer())) : null;
  if (shape && !sameShape(got.shapes.full, shape)) return reply(400, { error: 'bad_photo' });
  const token = form.get('large');
  const large = typeof token === 'string' && token ? await sentLarge(env, token, user.id, got.shapes.full) : null;
  if (large && 'error' in large) return reply(large.status, { error: large.error });

  let seen: string[];
  try {
    const list: unknown = JSON.parse(String(form.get('reports') ?? '[]'));
    if (!Array.isArray(list)) return reply(400, { error: 'bad_form' });
    seen = list.map(String).slice(0, REPORTS_LIMIT);
  } catch {
    return reply(400, { error: 'bad_form' });
  }
  const open = await openReports(env, fetcher);
  // A full page may leave some out.
  if (!open || open.length >= REPORTS_LIMIT) return reply(502, { error: 'panoramax' });
  const reports = reportsOf(open, row.panoramax_id);
  if (reports.some((r) => !seen.includes(r.id))) return reply(409, { error: 'report' });
  // Hidden without a request: its removal stopped halfway (src/placephotos.ts).
  if (row.status === 'hidden' && !reports.length) return reply(409, { error: 'removing' });

  const run = crypto.randomUUID();
  const jpeg = { httpMetadata: { contentType: 'image/jpeg' } };
  const job: Job = {
    run, step: 'hide', user: user.id, pic: row.panoramax_id, large: large?.sha256 ?? null,
    seen: reports.map((r) => r.id), issue: reports[0]?.issue ?? null, lease: 0, tried: 0, since: 0,
  };
  let won = false;
  try {
    for (const name of FILES) await staging.put(blurredKey(id, run, name), got.files[name], jpeg);
    if (large) {
      const obj = await staging.get(incomingKey(token as string));
      if (!obj) throw new Error('large missing');
      await staging.put(blurredKey(id, run, 'large'), new Uint8Array(await obj.arrayBuffer()), jpeg);
    }
    // From this write on it ends by itself, page open or not. The version is
    // checked again here: another blurring may have run from end to end. Nor
    // while a request is being filed or a «Keep» is under way (holdPhoto).
    won = (await db(env).prepare(
      `INSERT INTO import_state (key, value) SELECT ?1, ?2 WHERE ${VERSION_SQL('?3')} = ?4 AND NOT ${HELD_SQL('?3', '?5')} ON CONFLICT (key) DO NOTHING`,
    ).bind(BLURRING + id, JSON.stringify(job), id, row.version, Date.now()).run()).meta.changes > 0;
  } catch (err) {
    warn(`blur: store ${id}`)(err);
    return reply(502, { error: 'store' });
  }
  if (!won) {
    await staging.delete([...FILES, 'large' as const].map((f) => blurredKey(id, run, f))).catch(warn(`blur: delete the files of ${id}`));
    const latest = await read(env, id);
    return reply(409, { error: latest?.job ? 'busy' : latest?.version === row.version ? 'held' : 'changed' });
  }
  if (large) await staging.delete(incomingKey(token as string)).catch(warn(`blur: delete incoming ${id}`));
  // The files may have taken minutes to come up: the lease counts from now.
  return reply(200, { state: await finishBlur(env, id, fetcher, new Date(now.getTime() + Date.now() - started)) });
}

// POST /admin/desfocar/{id}/acabar: one more step. Answers { state }.
export async function continueBlur(request: Request, env: TakedownEnv, id: string, fetcher: Fetch = fetch, now = new Date()): Promise<Response> {
  const user = await moderatorOf(request, env);
  if (user instanceof Response) return user;
  if (!blurOpen(env)) return reply(503, { error: 'closed' });
  if (!UUID.test(id)) return reply(404, { error: 'gone' });
  return reply(200, { state: await finishBlur(env, id, fetcher, now) });
}

// --- The page ----------------------------------------------------------------------

const T = {
  pt: {
    title: 'Desfocar uma foto',
    of: (who: string, where: string) => `Foto de ${who}, em ${where}.`,
    intro: 'Confirma as matrículas sugeridas e marca cada cara ou matrícula legível que falte. O que vês na foto é o que fica publicado.',
    asked: 'Pedidos de remoção desta foto',
    askedHint: 'Ao desfocar respondes a estes pedidos: a foto volta a ficar pública, com as zonas desfocadas.',
    loading: 'A abrir a foto…',
    preview: 'A foto, com as zonas desfocadas',
    draw: 'Desenhar zona', add: 'Acrescentar zona', detect: 'Procurar matrículas', detectProgress: 'Progresso da procura de matrículas',
    listLabel: 'Zonas a desfocar',
    hint: 'As matrículas são procuradas no teu browser quando abres a foto, e as zonas sugeridas têm um ponto de interrogação. As caras marcas tu. Toca numa zona para a ligar ou desligar. Arrasta-a para a mover, e puxa as pegas dos cantos para mudar o tamanho; com o dedo, se não tiver pegas, mantém-no quieto em cima dela até aparecerem. A lista também as liga, desliga e apaga. Com o teclado: as setas movem a zona, Shift e setas mudam o tamanho, Delete apaga-a.',
    submit: 'Desfocar',
    small: 'Publicar só com 2048 px, sem o ficheiro grande. O original é apagado, por isso não se pode refazer depois.',
    what: 'Troca a foto no Panoramax, nos links estáticos e no armazenamento privado. O original é apagado de todos.',
    progress: 'Progresso da troca da foto',
    photoPage: 'Página da foto', place: 'Gerir este sítio', inbox: 'Por tratar',
    noscript: 'Esta página precisa de JavaScript: a foto é desfocada no teu browser.',
    forbidden: 'Só moderadores e administradores podem ver esta página.', back: 'Voltar à conta',
    gone: 'Não há nenhuma foto publicada com este código. Uma foto ainda na fila não se desfoca aqui: recusa-a, com o motivo.',
    closed: 'Desfocar está desligado: falta configurar a ligação ao Panoramax ou a limpeza da cache.',
    panoramax: 'O Panoramax não respondeu, por isso não sabemos se há pedidos de remoção desta foto. Tenta outra vez daqui a pouco.',
    removing: 'Esta foto está oculta porque uma remoção ficou a meio. Acaba-a em «Gerir um sítio».',
    js: {
      zone: 'Zona {n}', zoneOn: 'desfocada', zoneOff: 'desligada', zoneDelete: 'Apagar', zoneDeleteName: 'Apagar zona {n}',
      zonesNone: 'Sem zonas. Desenha uma por cima de cada cara ou matrícula legível.',
      zonesCount: '{on} de {all} zonas desfocadas',
      drawing: 'Arrasta por cima da cara ou da matrícula.',
      detecting: 'A procurar matrículas na foto… Podes começar já a marcar.',
      loadFailed: 'Não foi possível abrir a foto. Recarrega a página.',
      none: 'Marca pelo menos uma zona antes de desfocar.',
      preparing: 'A preparar a foto…', sending: 'A enviar a foto desfocada…',
      working: 'A foto está oculta enquanto é trocada. Costuma levar menos de um minuto; se fechares a página, acaba sozinha dentro de cerca de uma hora.',
      slow: 'Está a demorar mais do que o costume. A foto continua oculta e a troca acaba sozinha: podes fechar a página.',
      done: 'Feito: a foto está publicada com as zonas desfocadas. Um browser que já a tinha aberto pode mostrar a antiga até um dia.',
      report: 'Entretanto chegou outro pedido de remoção desta foto. Ela está oculta à espera de uma decisão: lê o pedido em «Por tratar» e vê aí se a foto já aparece desfocada.',
      goneState: 'Esta foto foi removida entretanto.',
      failed: 'Não foi possível enviar a foto. Nada mudou; tenta outra vez.',
      unknown: 'O servidor não chegou a responder, e a foto pode já estar a ser trocada. Recarrega a página para veres em que ponto está.',
      largeFailed: 'O ficheiro grande da foto não chegou ao servidor. Nada mudou. Espera um minuto e carrega outra vez em «Desfocar», ou marca a opção de a publicar só com 2048 px.',
      smaller: 'Este dispositivo não conseguiu fazer o ficheiro grande (até 4096 px), ou está a poupar dados. Nada mudou. Repete noutro dispositivo, ou marca a opção de publicar a foto só com 2048 px.',
      errors: {
        busy: 'Outro moderador já está a desfocar esta foto. Recarrega a página para veres em que ponto está.',
        changed: 'Outro moderador desfocou esta foto depois de a abrires. Recarrega a página para partires da versão atual. Nada mudou.',
        held: 'Está a chegar um pedido de remoção desta foto, ou outro moderador está a decidir um. Espera um minuto e recarrega a página. Nada mudou.',
        report: 'Chegou um pedido de remoção que ainda não viste. Recarrega a página para o leres. Nada mudou.',
        login: 'A tua sessão acabou. Entra outra vez e repete.',
        panoramax: 'O Panoramax não respondeu. Nada mudou; tenta outra vez.',
        gone: 'Esta foto já não está publicada.',
        removing: 'Esta foto está a ser removida. Nada mudou.',
      } as Record<string, string>,
    },
  },
  en: {
    title: 'Blur a photo',
    of: (who: string, where: string) => `Photo by ${who}, at ${where}.`,
    intro: 'Check the suggested number plates, and mark every readable face or number plate that is missing. What you see in the photo is what will be public.',
    asked: 'Removal requests on this photo',
    askedHint: 'Blurring answers these requests: the photo becomes public again, with the areas blurred.',
    loading: 'Opening the photo…',
    preview: 'The photo, with the areas blurred',
    draw: 'Draw an area', add: 'Add an area', detect: 'Look for number plates', detectProgress: 'Progress of the search for number plates',
    listLabel: 'Areas to blur',
    hint: 'Number plates are looked for in your browser when you open the photo, and the suggested areas have a question mark. Faces you mark yourself. Tap an area to turn it on or off. Drag it to move it, and pull the handles at its corners to resize it; with a finger, if it has no handles, hold still on it until they appear. The list also turns them on or off and deletes them. With the keyboard: the arrows move it, Shift and the arrows resize it, Delete removes it.',
    submit: 'Blur',
    small: 'Publish at 2048 px only, without the large file. The original is deleted, so it cannot be made later.',
    what: 'Replaces the photo on Panoramax, on the static links and in the private storage. The original is deleted from all of them.',
    progress: 'Progress of the replacement',
    photoPage: 'Photo page', place: 'Manage this place', inbox: 'To do',
    noscript: 'This page needs JavaScript: the photo is blurred in your browser.',
    forbidden: 'Only moderators and admins can see this page.', back: 'Back to the account',
    gone: 'There is no published photo with this code. A photo still in the queue is not blurred here: refuse it, with the reason.',
    closed: 'Blurring is off: the connection to Panoramax or the cache purge is not configured.',
    panoramax: 'Panoramax did not answer, so we do not know if there are removal requests on this photo. Try again shortly.',
    removing: 'This photo is hidden because a removal stopped halfway. Finish it in “Manage a place”.',
    js: {
      zone: 'Area {n}', zoneOn: 'blurred', zoneOff: 'off', zoneDelete: 'Delete', zoneDeleteName: 'Delete area {n}',
      zonesNone: 'No areas. Draw one over every readable face or number plate.',
      zonesCount: '{on} of {all} areas blurred',
      drawing: 'Drag over the face or the number plate.',
      detecting: 'Looking for number plates in the photo… You can start marking now.',
      loadFailed: 'The photo could not be opened. Reload the page.',
      none: 'Mark at least one area before blurring.',
      preparing: 'Preparing the photo…', sending: 'Sending the blurred photo…',
      working: 'The photo is hidden while it is replaced. It usually takes less than a minute; if you close the page, it finishes by itself within about an hour.',
      slow: 'It is taking longer than usual. The photo stays hidden and the replacement finishes by itself: you can close the page.',
      done: 'Done: the photo is public with the areas blurred. A browser that had it open before may show the old one for up to a day.',
      report: 'Another removal request on this photo came in meanwhile. It is hidden until someone decides: read the request in “To do”, and check there whether the photo is already blurred.',
      goneState: 'This photo was removed meanwhile.',
      failed: 'The photo could not be sent. Nothing changed; try again.',
      unknown: 'The server did not answer, and the photo may already be on its way. Reload the page to see how it is going.',
      largeFailed: 'The large file of the photo did not reach the server. Nothing changed. Wait a minute and press “Blur” again, or tick the option to publish it at 2048 px only.',
      smaller: 'This device could not make the large file (up to 4096 px), or it is saving data. Nothing changed. Repeat on another device, or tick the option to publish the photo at 2048 px only.',
      errors: {
        busy: 'Another moderator is already blurring this photo. Reload the page to see how it is going.',
        changed: 'Another moderator blurred this photo after you opened it. Reload the page to start from the current version. Nothing changed.',
        held: 'A removal request on this photo is coming in, or another moderator is deciding one. Wait a minute and reload the page. Nothing changed.',
        report: 'A removal request you have not seen came in. Reload the page to read it. Nothing changed.',
        login: 'Your session ended. Sign in again and repeat.',
        panoramax: 'Panoramax did not answer. Nothing changed; try again.',
        gone: 'This photo is no longer published.',
        removing: 'This photo is being removed. Nothing changed.',
      } as Record<string, string>,
    },
  },
};

// JSON inside <script type="application/json">: a "</script>" in a string must
// not close the element.
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

export function blurPage(lang: Lang, row: Row, reports: Report[]): string {
  const t = T[lang];
  const finishing = Boolean(row.job);
  const action = blurPath('pt', row.id);
  const where = `<span lang="pt-PT">${esc(row.station_name ?? row.station_id)}</span>`;
  const msg = {
    id: row.id, version: row.version, action, finishing, image: `${STAGING_PREFIX}${encodeURIComponent(row.id)}/large.jpg`,
    reports: reports.map((r) => r.id), ...t.js, ...zoomMessages(lang), ...searchMessages(lang),
  };
  const links = `<ul class="plain-list" id="blur-links"${finishing ? '' : ' hidden'}>
  <li><a href="${photoPath(lang, row.id)}">${t.photoPage}</a></li>
  <li><a href="${placePhotosPath(lang)}?${row.location_id ? 'local' : 'posto'}=${encodeURIComponent(row.location_id ?? row.station_id)}">${t.place}</a></li>
  <li><a href="${inboxPath(lang)}">${t.inbox}</a></li>
</ul>`;
  const editor = `<p id="blur-loading">${t.loading}</p>
<form id="blur" method="post" action="${action}" hidden>
${zoneStage(lang, t.preview)}
<div class="zone-tools">
  <button type="button" id="draw" class="button secondary" aria-pressed="false">${t.draw}</button>
  <button type="button" id="add-zone" class="button secondary">${t.add}</button>
  <button type="button" id="detect" class="button secondary">${t.detect}</button>
</div>
<progress id="detect-progress" class="upload-progress" aria-label="${esc(t.detectProgress)}" hidden></progress>
<p id="detect-status" class="status" role="status"></p>
<p id="zone-summary" class="status" role="status"></p>
<ul id="zone-list" class="zone-list" role="list" aria-label="${esc(t.listLabel)}" hidden></ul>
<p class="hint">${t.hint}</p>
<p class="hint">${zoomHint(lang)}</p>
<p class="check" id="small-row" hidden><input type="checkbox" id="small"> <label for="small">${t.small}</label></p>
<div class="zone-tools"><details class="photo-drawer danger"><summary class="button">${t.submit}…</summary>
<div class="drawer-body"><p>${t.what} <strong>${modLabels(lang).noUndo}</strong></p>
<button type="submit" class="button danger">${t.submit}</button></div></details></div>
</form>`;
  return [
    `<p>${t.of(`<span lang="">${esc(row.credit ?? BRAND)}</span>`, where)}${finishing ? '' : ` ${t.intro}`}</p>`,
    reports.length && !finishing ? `<section class="notice"><h2>${t.asked}</h2>\n${reportList(lang, reports)}\n<p>${t.askedHint}</p></section>` : '',
    `<noscript><p class="notice">${t.noscript}</p></noscript>`,
    `<section class="card blur-card">`,
    finishing ? '' : editor,
    `<progress id="blur-progress" class="upload-progress" aria-label="${esc(t.progress)}" hidden></progress>`,
    `<p id="blur-status" class="status" role="status" tabindex="-1"></p>`,
    `<p id="blur-error" class="notice" role="alert" hidden></p>`,
    links,
    `</section>`,
    `<script type="application/json" id="blur-msg">${scriptJson(msg)}</script>`,
  ].filter(Boolean).join('\n');
}

// GET /admin/desfocar/{id} and /en/admin/blur/{id}.
export async function blurHtml(
  lang: Lang, request: Request, env: TakedownEnv, id: string, headers: Record<string, string>, fetcher: Fetch = fetch,
): Promise<Response> {
  const t = T[lang];
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return new Response(null, { status: 302, headers: { location: `/auth/osm/login?next=${encodeURIComponent(blurPath(lang, id))}`, 'cache-control': 'no-store' } });
  const show = (status: number, body: string, module?: string) => page(lang, layout({
    lang, title: `${t.title} · ${BRAND}`, description: t.title, noindex: true, module,
    switchTo: { pt: blurPath('pt', id), en: blurPath('en', id) }, body,
  }), status, headers);
  if (!canModerate(user.role)) {
    return show(403, `<div class="page-msg">\n<h1>${t.title}</h1>\n<p>${t.forbidden}</p>\n<p><a href="${accountPath(lang)}">${t.back}</a></p>\n</div>`);
  }
  const top = `${modNav(lang, 'place')}\n<h1>${t.title}</h1>\n`;
  const say = (status: number, text: string) => show(status, `${top}<p class="notice" role="alert">${text}</p>`);
  if (!blurOpen(env)) return say(503, t.closed);
  const row = UUID.test(id) ? await read(env, id) : null;
  if (!row || row.status === 'removed') return say(404, t.gone);
  if (row.job) return show(200, top + blurPage(lang, row, []), '/blur.js');
  const open = await openReports(env, fetcher);
  if (!open || open.length >= REPORTS_LIMIT) return say(502, t.panoramax);
  const reports = reportsOf(open, row.panoramax_id);
  if (row.status === 'hidden' && !reports.length) return say(409, t.removing);
  return show(200, top + blurPage(lang, row, reports), '/blur.js');
}
