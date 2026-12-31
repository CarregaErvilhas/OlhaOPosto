// Galleries on Panoramax (Docs/arquitetura.md, *Galerias no Panoramax*).
//
// Panoramax is made for street sequences: its viewer steps from one picture
// to the next of the same sequence with arrows. Every photo of a station, and
// every photo of a location (a hub or a station area), goes into one upload
// set of its own, so it becomes one sequence: the main photo, the sockets and
// the rating plates of a station side by side, at the same point, and the
// viewer goes from one to the other.
//
// - A photo reaches Panoramax only once approved (approvePhoto in
//   src/moderation.ts), into the gallery of where it is: a «Local» photo into
//   its location's, any other into its station's. Until then all its sizes
//   wait in pictures-staging, so a picture inside a public sequence never has
//   to be hidden before anyone decided on it.
// - Adding a file to a set that was completed opens it again; completing it
//   once more dispatches it, and Panoramax reuses the sequence it made the
//   first time (panoramax/tests/test_galleries.py checks both).
// - A gallery's position is fixed when it is made (placeGallery): the
//   station's or the location's, moved a few metres when another gallery is
//   already there, so a location never shares a point with one of its
//   stations, nor two stations with each other.
// - Files are named <rank>-<photo id>.jpg and the set is sorted by file name,
//   so the viewer shows the station photos first, then the sockets, then the
//   plates (and in a location: overview, entrance, signs).
import { isCleanJpeg, jpegSize, stripMetadata } from '../public/jpeg.js';
import { PARTS, categoryOf, type Placement } from './categories.ts';
import { PANORAMAX_URL } from './pages.ts';
import { warn } from './tasks.ts';
import { distanceM } from './types.ts';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
interface Db { prepare(sql: string): Stmt; batch(stmts: Stmt[]): Promise<unknown> }
export interface GalleryEnv {
  DB: unknown;
  PANORAMAX_TOKEN?: string;
  PANORAMAX_URL?: string;
  STAGING?: unknown;
}
interface Staging {
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  // null when onlyIf refused it.
  put(key: string, value: Uint8Array, options?: {
    httpMetadata?: { contentType?: string }; onlyIf?: { etagDoesNotMatch: string };
  }): Promise<unknown>;
}
const db = (env: GalleryEnv) => env.DB as unknown as Db;

export const SITE_TAG = 'OlhaOPosto|site';
export const AUTHOR_TAG = 'OlhaOPosto|author';
export const KIND_TAG = 'OlhaOPosto|kind';
export const LOCATION_TAG = 'OlhaOPosto|location';
export const EVSE_TAG = 'osm|ref:EU:EVSE';

// The longest side of `full`, the file behind the .full.jpg static links.
export const FULL_PX = 2048;
// The private copy of the 2048 px file, next to main.jpg and thumb.jpg.
export const fullKey = (photoId: string) => `${photoId}/full.jpg`;
// The one up to 4096 px that only Panoramax gets (a photo no larger than 2048 px
// has none). Only until Panoramax has it: then ours goes (sweepLarge in
// src/photos.ts) and its copy is the only one. Under a prefix of its own, so
// the sweep lists just these.
export const LARGE = 'large/';
export const largeKey = (photoId: string) => `${LARGE}${photoId}.jpg`;
export const stagedKeys = (photoId: string) => [`${photoId}/main.jpg`, `${photoId}/thumb.jpg`, fullKey(photoId), largeKey(photoId)];
// Where that larger file waits for its photo (uploadLarge in src/photos.ts).
export const INCOMING = 'incoming/';
export const incomingKey = (token: string) => `${INCOMING}${token}.jpg`;

export class PanoramaxError extends Error {
  readonly status: number;
  // The picture a request that failed halfway left on Panoramax.
  readonly pictureId?: string;
  constructor(status: number, what = 'panoramax', pictureId?: string) {
    super(`${what} ${status}`);
    this.status = status;
    this.pictureId = pictureId;
  }
}

// --- Panoramax ---------------------------------------------------------------

const base = (env: GalleryEnv) => env.PANORAMAX_URL ?? PANORAMAX_URL;
const auth = (env: GalleryEnv) => ({ authorization: `Bearer ${env.PANORAMAX_TOKEN}`, 'user-agent': 'OlhaOPosto' });

async function call(env: GalleryEnv, fetcher: Fetch, path: string, init: RequestInit = {}): Promise<Response> {
  const r = await fetcher(base(env) + path, { ...init, headers: { ...auth(env), ...(init.headers ?? {}) } })
    .catch(() => null);
  if (!r) throw new PanoramaxError(0);
  return r;
}
async function json(env: GalleryEnv, fetcher: Fetch, path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const r = await call(env, fetcher, path, init);
  if (!r.ok) throw new PanoramaxError(r.status);
  return await r.json().catch(() => ({})) as Record<string, unknown>;
}

// Panoramax asked from inside a lease (a step of src/blur.ts, or a hold, below):
// every request ends by a deadline well before the lease does, so none that
// this run started can delete or hide what the next one put there. unsure():
// a request that changes something was sent and nobody said how it ended (no
// answer, or a gateway's); Panoramax may still be at it, so the lease must run
// out by itself.
export const LEASE_MS = 120_000;
export const DEADLINE_MS = 60_000;
const GATEWAY = [502, 504, 520, 521, 522, 523, 524];
export function bounded(fetcher: Fetch, ms = DEADLINE_MS): { fetcher: Fetch; unsure: () => boolean } {
  const deadline = AbortSignal.timeout(ms);
  let unsure = false;
  return {
    unsure: () => unsure,
    fetcher: async (url, init = {}) => {
      deadline.throwIfAborted();
      // The cache purge changes nothing on Panoramax.
      const changes = (init.method ?? 'GET') !== 'GET' && !new URL(url).pathname.endsWith('/purge_cache');
      try {
        const r = await fetcher(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline });
        if (changes && GATEWAY.includes(r.status)) unsure = true;
        return r;
      } catch (err) {
        if (changes) unsure = true;
        throw err;
      }
    },
  };
}
const set = (id: string) => `/api/upload_sets/${encodeURIComponent(id)}`;

// A new gallery: public from the start (its pictures are all approved), one
// sequence whatever the distance or time between pictures, none of them
// dropped as a duplicate of another at the same point, sorted by file name.
export async function createGallerySet(env: GalleryEnv, fetcher: Fetch, title: string): Promise<string> {
  const body = await json(env, fetcher, '/api/upload_sets', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title, no_split: true, no_deduplication: true, sort_method: 'filename-asc', visibility: 'anyone' }),
  });
  const id = String(body.id ?? '');
  if (!id) throw new PanoramaxError(502);
  return id;
}

export interface PictureFile {
  bytes: Uint8Array;
  fileName: string;
  lat: number;
  lon: number;
  takenAt: string;
  semantics: { key: string; value: string }[];
  // Keep this id (the migration of the old one-photo sets,
  // scripts/galleries.ts); a new one otherwise.
  pictureId?: string;
}

// A multipart/form-data body, put together by hand. The runtime's own FormData
// took about 2 ms of CPU per MB here, and the Free plan gives a request 10 ms:
// too much for a 4096 px photo, more so in a request that also stores it or
// approves several. This is one copy of the bytes. Names and file names are
// ours, never someone's text, so nothing needs escaping.
export function multipart(
  parts: { name: string; value: string | Uint8Array; fileName?: string; type?: string }[],
): { body: Uint8Array; contentType: string } {
  const boundary = `olhaoposto-${crypto.randomUUID()}`;
  const text = new TextEncoder();
  const chunks: Uint8Array[] = [];
  for (const p of parts) {
    const file = p.fileName === undefined ? '' : `; filename="${p.fileName}"`;
    const type = p.type === undefined ? '' : `content-type: ${p.type}\r\n`;
    chunks.push(
      text.encode(`--${boundary}\r\ncontent-disposition: form-data; name="${p.name}"${file}\r\n${type}\r\n`),
      typeof p.value === 'string' ? text.encode(p.value) : p.value,
      text.encode('\r\n'),
    );
  }
  chunks.push(text.encode(`--${boundary}--\r\n`));
  const body = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;
  for (const c of chunks) { body.set(c, at); at += c.byteLength; }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

// One file into a set, then the set completed, which dispatches it: the
// picture joins the set's sequence a few seconds later. Returns its id;
// `existing` when the same file was already in this set (an approval tried
// again after a failure halfway), whose picture is then the one returned. A
// PanoramaxError 409 is the same file elsewhere on Panoramax.
export async function addPicture(
  env: GalleryEnv, fetcher: Fetch, setId: string, p: PictureFile,
): Promise<{ id: string; existing: boolean }> {
  const { body: form, contentType } = multipart([
    // Panoramax only takes .jpg file names.
    { name: 'file', value: p.bytes, fileName: p.fileName, type: 'image/jpeg' },
    { name: 'override_latitude', value: String(p.lat) },
    { name: 'override_longitude', value: String(p.lon) },
    { name: 'override_capture_time', value: p.takenAt },
    { name: 'isBlurred', value: 'true' },
    ...(p.pictureId ? [{ name: 'picture_id', value: p.pictureId }] : []),
    { name: 'semantics', value: JSON.stringify(p.semantics), fileName: 'semantics.json', type: 'application/json' },
  ]);
  const r = await call(env, fetcher, `${set(setId)}/files`, { method: 'POST', body: form, headers: { 'content-type': contentType } });
  const body = await r.json().catch(() => ({})) as { picture_id?: unknown; existing_item?: { id?: unknown } };
  let out: { id: string; existing: boolean };
  if (r.ok) out = { id: String(body.picture_id ?? ''), existing: false };
  else if (r.status === 409 && body.existing_item?.id) out = { id: String(body.existing_item.id), existing: true };
  else throw new PanoramaxError(r.status);
  if (!out.id) throw new PanoramaxError(502);
  // The file is in the set: the next one completed there, of any photo, takes
  // it along. So a caller that will not send it again must know its id.
  try {
    await json(env, fetcher, `${set(setId)}/complete`, { method: 'POST' });
  } catch (err) {
    throw new PanoramaxError(err instanceof PanoramaxError ? err.status : 502, 'panoramax complete', out.id);
  }
  return out;
}

// true when the set is gone (a 404 counts).
export async function deleteSet(env: GalleryEnv, fetcher: Fetch, setId: string): Promise<boolean> {
  const r = await call(env, fetcher, set(setId), { method: 'DELETE' }).catch(() => null);
  return Boolean(r && (r.ok || r.status === 404));
}

// The id Panoramax's item routes take where a picture is not in a sequence
// yet (just uploaded, not dispatched): they read only the picture id
// (panoramax/tests/test_galleries.py).
const NO_SEQUENCE = '00000000-0000-0000-0000-000000000000';

// One picture deleted, leaving the rest of its gallery. true when it is gone
// (a 404 counts). Two requests: the item, for its sequence, then the delete.
export async function deletePicture(env: GalleryEnv, fetcher: Fetch, pictureId: string): Promise<boolean> {
  const pic = encodeURIComponent(pictureId);
  const item = await call(env, fetcher, `/api/pictures/${pic}`).catch(() => null);
  const seq = item?.ok ? String((await item.json().catch(() => ({})) as { collection?: unknown }).collection ?? '') : '';
  const r = await call(env, fetcher, `/api/collections/${encodeURIComponent(seq || NO_SEQUENCE)}/items/${pic}`, { method: 'DELETE' })
    .catch(() => null);
  return Boolean(r && (r.ok || r.status === 404));
}

// Only the service account sees it: what a removal request does to a picture
// (src/takedown.ts, hideCopies). true when done, or the picture is gone.
export async function hidePicture(env: GalleryEnv, fetcher: Fetch, pictureId: string): Promise<boolean> {
  const r = await call(env, fetcher, `/api/pictures/${encodeURIComponent(pictureId)}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ visibility: 'owner-only' }),
  }).catch(() => null);
  return Boolean(r && (r.ok || r.status === 404));
}

// Whether Panoramax still has delete jobs waiting: it deletes a picture's files
// in a background job keyed by the picture id, after the row is gone, so a
// picture sent again with the same id before that job ran would lose its files
// to it (panoramax/tests/test_galleries.py checks the route and the task
// name). true too when it cannot say.
export async function deletesPending(env: GalleryEnv, fetcher: Fetch): Promise<boolean> {
  const r = await call(env, fetcher, '/api/jobs/stats').catch(() => null);
  const body = r?.ok ? await r.json().catch(() => null) as { jobs_groups?: { task?: string; nb_jobs?: number }[] } | null : null;
  return !body || (body.jobs_groups ?? []).some((g) => g.task === 'delete' && (g.nb_jobs ?? 0) > 0);
}

// Whether Panoramax has the picture; null when it cannot say (anything but a
// 200 or a 404).
export async function pictureThere(env: GalleryEnv, fetcher: Fetch, pictureId: string): Promise<boolean | null> {
  const r = await call(env, fetcher, `/api/pictures/${encodeURIComponent(pictureId)}`).catch(() => null);
  return r?.ok ? true : r?.status === 404 ? false : null;
}
export const pictureGone = async (env: GalleryEnv, fetcher: Fetch, pictureId: string): Promise<boolean> =>
  (await pictureThere(env, fetcher, pictureId)) === false;

// The file Panoramax was given, as it serves it, without the EXIF it writes into it
// (the station's position, the capture time).
export async function hdBytes(env: GalleryEnv, fetcher: Fetch, pictureId: string): Promise<Uint8Array> {
  const r = await call(env, fetcher, `/api/pictures/${encodeURIComponent(pictureId)}/hd.jpg`);
  if (!r.ok) throw new PanoramaxError(r.status, 'panoramax hd');
  const clean = stripMetadata(new Uint8Array(await r.arrayBuffer()));
  if (!clean || !isCleanJpeg(clean)) throw new Error('panoramax hd not clean');
  return clean;
}

const longSide = (bytes: Uint8Array) => {
  const s = jpegSize(bytes);
  return s ? Math.max(s.width, s.height) : 0;
};

// The file a photo's gallery gets: the one up to 4096 px, or `full` for a photo
// that has none (large_sha256). Once approved, the larger one is only on
// Panoramax: it comes back from there. When Panoramax cannot say (anything but
// a 404), this throws rather than settle for the smaller file. durable as in
// fullBytes.
export async function largestBytes(
  env: GalleryEnv, fetcher: Fetch, p: { id: string; panoramax_id: string | null; large_sha256?: string | null }, durable = false,
): Promise<Uint8Array | null> {
  if (!p.large_sha256) return fullBytes(env, fetcher, p, durable);
  const staging = env.STAGING as Staging | undefined;
  const large = await staging?.get(largeKey(p.id));
  if (large) return new Uint8Array(await large.arrayBuffer());
  if (p.panoramax_id) {
    const hd = await hdBytes(env, fetcher, p.panoramax_id).catch((err) => {
      if (err instanceof PanoramaxError && err.status === 404) return null;
      throw err;
    });
    if (hd && longSide(hd) > FULL_PX) return keepCopy(staging, largeKey(p.id), hd, durable);
  }
  return fullBytes(env, fetcher, p, durable);
}

// A file that came from Panoramax, kept in pictures-staging. If it cannot be,
// Panoramax still has it and the next call fetches it again: null with
// `durable`, whose caller is about to delete it there. Never over a copy stored
// while it was coming: a moderator may have blurred the photo meanwhile
// (src/blur.ts), and this one is the original. That copy is then the answer.
async function keepCopy(staging: Staging | undefined, key: string, bytes: Uint8Array, durable: boolean): Promise<Uint8Array | null> {
  try {
    if (!staging) throw new Error('no staging');
    const put = await staging.put(key, bytes, { httpMetadata: { contentType: 'image/jpeg' }, onlyIf: { etagDoesNotMatch: '*' } });
    if (put === null) {
      const there = await staging.get(key);
      return there ? new Uint8Array(await there.arrayBuffer()) : null;
    }
  } catch {
    if (durable) return null;
  }
  return bytes;
}

// The 2048 px file of a photo: the private copy, else (a photo sent before the
// galleries, which went to Panoramax on upload) Panoramax's, kept in
// pictures-staging from then on. Null when neither exists.
// durable: null unless the copy is in staging, so a caller about to delete
// the picture never holds the only copy in memory.
export async function fullBytes(
  env: GalleryEnv, fetcher: Fetch, p: { id: string; panoramax_id: string | null }, durable = false,
): Promise<Uint8Array | null> {
  const staging = env.STAGING as Staging | undefined;
  const obj = await staging?.get(fullKey(p.id));
  if (obj) return new Uint8Array(await obj.arrayBuffer());
  if (!p.panoramax_id) return null;
  const bytes = await hdBytes(env, fetcher, p.panoramax_id);
  // Panoramax has the larger file of a photo sent since: not the one asked for.
  if (longSide(bytes) > FULL_PX) return null;
  return keepCopy(staging, fullKey(p.id), bytes, durable);
}

// --- A picture on its way to another gallery ---------------------------------

// One row in import_state per photo whose picture may be gone from Panoramax
// while its row still names it: written before the old picture is deleted,
// removed once the row names the new one. Until then the photo is moved again
// even if a moderator put it back where it was (its row then names the right
// gallery, but a picture that is not there), and our copy of its file, maybe
// the only one, is not swept (sweepLarge in src/photos.ts).
export const RELOCATING = 'relocating:';
export const RELOCATING_IDS_SQL =
  `SELECT substr(key, ${RELOCATING.length + 1}) FROM import_state WHERE key >= '${RELOCATING}' AND key < 'relocating;'`;
// Written together with the counter that wakes the cron up.
export const markRelocating = (env: GalleryEnv, photoId: string) => db(env).batch([
  db(env).prepare(`INSERT INTO import_state (key, value) VALUES (?, '1') ON CONFLICT (key) DO NOTHING`).bind(RELOCATING + photoId),
  db(env).prepare(RELOCATE_PENDING_SQL),
]);

// Bumped inside the same transaction as any move, merge or location alias that
// may leave a published photo in the wrong gallery. The 6-hour cron reads this
// 1-row key first and skips the photos scan when it is '0' (src/relocate.ts).
export const RELOCATE_PENDING_SQL =
  `INSERT INTO import_state (key, value) VALUES ('relocate_pending', '1')
     ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`;

// --- A published photo being blurred (src/blur.ts) ----------------------------

// One row in import_state per photo a moderator blurred whose original is not
// yet replaced everywhere: written once the new files are stored, removed when
// the photo is public again. While it is there nothing else may publish or
// send this photo: not a «Keep» (src/takedown.ts), nor a move to another
// gallery (src/relocate.ts).
export const BLURRING = 'blurring:';
export const BLURRING_IDS_SQL =
  `SELECT substr(key, ${BLURRING.length + 1}) FROM import_state WHERE key >= '${BLURRING}' AND key < 'blurring;'`;
// The last time it was blurred, 0 when never: the bytes read under another
// version are not the photo's any more. An id, not a date: two Workers' clocks
// need not agree. By the index on (kind, subject).
export const VERSION_SQL = (id: string) =>
  `(SELECT COALESCE(MAX(b.id), 0) FROM moderation_log b WHERE b.kind IN ('photo', 'takedown') AND b.subject = ${id} AND b.decision = 'blurred')`;
export const isBlurring = async (env: GalleryEnv, photoId: string): Promise<boolean> =>
  (await db(env).prepare('SELECT 1 AS x FROM import_state WHERE key = ?').bind(BLURRING + photoId).first()) !== null;

// While a removal request on a photo is being filed, or a moderator's «Keep» is
// under way (src/takedown.ts), no blurring may start, and neither starts during
// a blurring: it deletes the picture, and with it a request filed meanwhile,
// and sends another with the same id, which a late «hide» would hit. One row in
// import_state each, `hold:<photo>:<uuid>`, with until when it counts (ms).
export const HOLD = 'hold:';
export const HELD_SQL = (id: string, now: string) =>
  `EXISTS (SELECT 1 FROM import_state h WHERE h.key >= '${HOLD}' || ${id} || ':' AND h.key < '${HOLD}' || ${id} || ';' AND CAST(h.value AS INTEGER) > ${now})`;
// Null while the photo is being blurred. sent: a blurring that already
// published the new picture, and only has its links left, does not count.
export async function holdPhoto(env: GalleryEnv, photoId: string, opts: { sent?: boolean } = {}): Promise<string | null> {
  const key = `${HOLD}${photoId}:${crypto.randomUUID()}`;
  const now = Date.now();
  const [, r] = await db(env).batch([
    // What a Worker that stopped halfway left.
    db(env).prepare(`DELETE FROM import_state WHERE key >= '${HOLD}' AND key < 'hold;' AND CAST(value AS INTEGER) <= ?`).bind(now),
    db(env).prepare(
      `INSERT INTO import_state (key, value) SELECT ?1, ?2
        WHERE NOT EXISTS (SELECT 1 FROM import_state WHERE key = ?3${opts.sent ? ` AND json_extract(value, '$.step') <> 'publish'` : ''})`,
    ).bind(key, String(now + LEASE_MS), BLURRING + photoId),
  ]) as { meta: { changes: number } }[];
  return r.meta.changes > 0 ? key : null;
}
export const releaseHold = (env: GalleryEnv, key: string) =>
  db(env).prepare('DELETE FROM import_state WHERE key = ?').bind(key).run().catch(warn('galleries: release a hold'));

// --- A picture no photo names --------------------------------------------------

// Sent by a run that a blurring overtook: no row will ever name it, so no
// removal would find it. One row in import_state per picture, written before
// the delete and removed after it; the hourly cron (dropOrphans) tries again
// the ones Panoramax would not delete. The value is until when to leave it alone
// (ms): a move between galleries (src/relocate.ts) writes the row before it
// sends the picture, and takes it back when the photo's row names it.
export const ORPHAN = 'orphan:';
const SENDING_MS = 30 * 60_000; // Longer than a cron run may take.
export const noteSending = (env: GalleryEnv, pictureId: string) => db(env).prepare(
  `INSERT INTO import_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
).bind(ORPHAN + pictureId, String(Date.now() + SENDING_MS)).run();
export async function dropPicture(env: GalleryEnv, fetcher: Fetch, pictureId: string): Promise<boolean> {
  await db(env).prepare(`INSERT INTO import_state (key, value) VALUES (?, '1') ON CONFLICT (key) DO UPDATE SET value = '1'`)
    .bind(ORPHAN + pictureId).run().catch(warn(`galleries: note the picture ${pictureId}`));
  if (!(await deletePicture(env, fetcher, pictureId))) {
    await hidePicture(env, fetcher, pictureId);
    return false;
  }
  // Left behind, the next run finds the picture gone (a 404) and clears it.
  await db(env).prepare('DELETE FROM import_state WHERE key = ?').bind(ORPHAN + pictureId).run()
    .catch(warn(`galleries: forget the picture ${pictureId}`));
  return true;
}

// Never one that a photo names after all: a blurring sends the same id again.
// In no order, so the ones Panoramax keeps refusing never hold back the others.
const ORPHANS_BATCH = 3; // Three requests each at most, of the 50 of the Free plan.
export async function dropOrphans(env: GalleryEnv, fetcher: Fetch = fetch, now = Date.now()): Promise<number> {
  if (!env.PANORAMAX_TOKEN) return 0;
  const { results } = await db(env).prepare(
    `SELECT substr(i.key, ${ORPHAN.length + 1}) AS id FROM import_state i
      WHERE i.key >= '${ORPHAN}' AND i.key < 'orphan;' AND CAST(i.value AS INTEGER) <= ?
        AND NOT EXISTS (SELECT 1 FROM photos p WHERE p.panoramax_id = substr(i.key, ${ORPHAN.length + 1})
                           AND p.panoramax_id IS NOT NULL AND p.status IN ('published', 'hidden'))
      ORDER BY random() LIMIT ${ORPHANS_BATCH}`,
  ).bind(now).all<{ id: string }>();
  let dropped = 0;
  for (const { id } of results) if (await dropPicture(env, fetcher, id)) dropped++;
  return dropped;
}

// --- Where a gallery goes ----------------------------------------------------

export type GalleryKind = 'station' | 'location';
export interface GalleryKey { kind: GalleryKind; ref: string }
export interface Gallery { upload_set: string; lat: number; lon: number }

export const galleryOf = (p: { station_id: string; location_id?: string | null }): GalleryKey =>
  p.location_id ? { kind: 'location', ref: p.location_id } : { kind: 'station', ref: p.station_id };

// Closer than this, two galleries are one point on the map at any zoom.
export const GALLERY_GAP_M = 2;
// How far a gallery moves, per ring, when its point is taken.
export const GALLERY_STEP_M = 3;
const RINGS = 4;
const round7 = (x: number) => Math.round(x * 1e7) / 1e7;

// The point of a new gallery: its own, or the first free one around it, ring
// by ring (3, 6, 9, 12 m), north first and clockwise. Deterministic: the same
// neighbours give the same point.
export function placeGallery(at: { lat: number; lon: number }, others: { lat: number; lon: number }[]): { lat: number; lon: number } {
  const free = (p: { lat: number; lon: number }) => others.every((o) => distanceM(p.lat, p.lon, o.lat, o.lon) >= GALLERY_GAP_M);
  if (free(at)) return at;
  const mLat = 1 / 111_320;
  const mLon = mLat / Math.max(Math.cos((at.lat * Math.PI) / 180), 1e-6);
  let last = at;
  for (let ring = 1; ring <= RINGS; ring++) {
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4;
      const d = ring * GALLERY_STEP_M;
      last = { lat: round7(at.lat + d * Math.cos(a) * mLat), lon: round7(at.lon + d * Math.sin(a) * mLon) };
      if (free(last)) return last;
    }
  }
  return last;
}

// About 15 m around a point, for the galleries that may be in the way.
const NEAR_DEG = 15 / 111_320;

export async function findGallery(env: GalleryEnv, key: GalleryKey): Promise<Gallery | null> {
  return db(env).prepare('SELECT upload_set, lat, lon FROM galleries WHERE kind = ? AND ref = ?')
    .bind(key.kind, key.ref).first<Gallery>();
}

// The gallery of a station or a location, made on its first photo. Two
// approvals racing both make a set; the first row written wins, and the other
// set (still empty) is deleted.
export async function ensureGallery(env: GalleryEnv, fetcher: Fetch, key: GalleryKey, now = new Date()): Promise<Gallery> {
  const found = await findGallery(env, key);
  if (found) return found;
  const origin = await db(env).prepare(`SELECT lat, lon FROM ${key.kind === 'station' ? 'stations' : 'locations'} WHERE id = ?`)
    .bind(key.ref).first<{ lat: number | null; lon: number | null }>();
  if (origin?.lat == null || origin.lon == null) throw new Error(`no position for ${key.kind} ${key.ref}`);
  const cos = Math.max(Math.cos((origin.lat * Math.PI) / 180), 1e-6);
  const { results: near } = await db(env).prepare(
    'SELECT lat, lon FROM galleries WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?',
  ).bind(origin.lat - NEAR_DEG, origin.lat + NEAR_DEG, origin.lon - NEAR_DEG / cos, origin.lon + NEAR_DEG / cos)
    .all<{ lat: number; lon: number }>();
  const at = placeGallery({ lat: origin.lat, lon: origin.lon }, near);
  const setId = await createGallerySet(env, fetcher, `OlhaOPosto ${key.ref}`);
  let won = false;
  try {
    won = (await db(env).prepare(
      `INSERT INTO galleries (kind, ref, upload_set, lat, lon, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (kind, ref) DO NOTHING`,
    ).bind(key.kind, key.ref, setId, at.lat, at.lon, now.toISOString()).run()).meta.changes === 1;
  } catch (err) {
    await deleteSet(env, fetcher, setId);
    throw err;
  }
  if (won) return { upload_set: setId, ...at };
  await deleteSet(env, fetcher, setId);
  const other = await findGallery(env, key);
  if (!other) throw new Error(`gallery ${key.kind} ${key.ref} vanished`);
  return other;
}

// --- One photo ---------------------------------------------------------------

export interface GalleryPhoto extends Placement {
  id: string;
  station_id: string;
  credit: string | null;
  taken_at: string | null;
  created_at: string;
  // Set when the photo has a file larger than 2048 px (largestBytes).
  large_sha256?: string | null;
}

// The file name sorts the gallery: station photos, sockets, plates; and in a
// location, overview, entrance, signs.
export function fileName(p: GalleryPhoto): string {
  const c = categoryOf(p);
  const rank = c === 'local' ? 1 + Math.max(0, (PARTS as readonly string[]).indexOf(p.part ?? 'overview'))
    : c === 'posto' ? 1 : c === 'tomada' ? 2 : 3;
  return `${rank}-${p.id}.jpg`;
}

// The tags a photo carries on Panoramax, from where it is now. The EVSE tag
// carries the code as the NAP publishes it (PT*EDP*E*LSB*90050*01).
export function semanticsOf(p: GalleryPhoto, evseId: string | null): { key: string; value: string }[] {
  return [
    ...(evseId ? [{ key: EVSE_TAG, value: evseId }] : []),
    { key: SITE_TAG, value: p.station_id },
    ...(p.credit ? [{ key: AUTHOR_TAG, value: p.credit }] : []),
    ...(p.kind === 'plate' ? [{ key: KIND_TAG, value: 'plate' }] : []),
    ...(p.location_id ? [{ key: LOCATION_TAG, value: p.location_id }] : []),
  ];
}
export async function semanticsFor(env: GalleryEnv, p: GalleryPhoto): Promise<{ key: string; value: string }[]> {
  const evse = p.evse_compact
    ? (await db(env).prepare('SELECT evse_id FROM evses WHERE station_id = ? AND evse_compact = ? LIMIT 1')
      .bind(p.station_id, p.evse_compact).first<{ evse_id: string | null }>())?.evse_id ?? null
    : null;
  return semanticsOf(p, evse);
}

// Panoramax wants a time zone. EXIF often has none; then it is the phone's
// local time, which in Portugal is at most an hour off UTC. Without a date,
// when it was sent.
export function captureTime(takenAt: string | null, fallback: string): string {
  if (!takenAt) return fallback;
  return takenAt.length === 19 ? `${takenAt}Z` : takenAt;
}

// Sends one photo into its gallery (made if needed) and returns where it is.
// The caller writes photos.panoramax_set and panoramax_id, and deletes the
// picture again if it cannot. Requests: the gallery (first photo only), the
// file and the completion; one more for a photo whose file is only on Panoramax
// (fullBytes).
export async function sendToGallery(
  env: GalleryEnv, fetcher: Fetch, p: GalleryPhoto & { panoramax_id: string | null }, now = new Date(),
  opts: { pictureId?: string; bytes?: Uint8Array } = {},
): Promise<{ upload_set: string; picture_id: string; existing: boolean }> {
  const bytes = opts.bytes ?? await largestBytes(env, fetcher, p);
  if (!bytes) throw new PanoramaxError(404, 'no file');
  const gallery = await ensureGallery(env, fetcher, galleryOf(p), now);
  const { id, existing } = await addPicture(env, fetcher, gallery.upload_set, {
    bytes,
    fileName: fileName(p),
    lat: gallery.lat,
    lon: gallery.lon,
    takenAt: captureTime(p.taken_at, p.created_at),
    semantics: await semanticsFor(env, p),
    pictureId: opts.pictureId,
  });
  return { upload_set: gallery.upload_set, picture_id: id, existing };
}

// Is this upload set one of the galleries? A photo sent before the galleries
// has a one-photo set of its own (deleted with the photo, which the gallery
// never is).
export async function isGallerySet(env: GalleryEnv, setId: string | null): Promise<boolean> {
  if (!setId) return false;
  return (await db(env).prepare('SELECT 1 AS x FROM galleries WHERE upload_set = ?').bind(setId).first()) !== null;
}

// The pictures a gallery holds for this photo, by the end of its file name
// (`-<photo id>.jpg`, whatever its category was then): an approval that
// failed halfway can leave one the row does not know about, and a move
// another. Throws when Panoramax cannot say.
async function picturesInGallery(env: GalleryEnv, fetcher: Fetch, setId: string, photoId: string): Promise<string[]> {
  const body = await json(env, fetcher, `${set(setId)}/files`) as { files?: { file_name?: string; picture_id?: string | null }[] };
  // An answer without the list is not "no picture": the caller must not
  // take it as nothing left.
  if (!Array.isArray(body.files)) throw new PanoramaxError(502, 'panoramax files list');
  return body.files.flatMap((f) => (f.file_name?.endsWith(`-${photoId}.jpg`) && f.picture_id ? [f.picture_id] : []));
}

// Pictures of this photo that an approval which failed halfway left in a
// gallery, deleted: in the gallery of where it is now and of every place a
// moderator moved it from (photo_moves), since a move does not touch
// Panoramax. former: only the galleries it was moved from (an approval does
// this before it sends the file, or Panoramax would refuse the same file in
// a second gallery). gone: the ids deleted are added to it. keep: the picture
// the photo has, left alone. true when none
// is left; false when Panoramax could not say or did not delete one. No
// request for a photo never moved to another gallery, with former.
export async function leftoversGone(
  env: GalleryEnv, fetcher: Fetch, p: { id: string; station_id: string; location_id?: string | null },
  opts: { former?: boolean; gone?: string[]; keep?: string | null } = {},
): Promise<boolean> {
  const { results: moves } = await db(env).prepare(
    'SELECT from_station AS station_id, from_location AS location_id FROM photo_moves WHERE photo_id = ?',
  ).bind(p.id).all<{ station_id: string; location_id: string | null }>();
  const keys = new Map<string, GalleryKey>();
  const here = galleryOf(p);
  for (const k of [here, ...moves.map(galleryOf)]) keys.set(`${k.kind}:${k.ref}`, k);
  if (opts.former) keys.delete(`${here.kind}:${here.ref}`);
  let ok = true;
  for (const key of keys.values()) {
    const gallery = await findGallery(env, key);
    if (!gallery) continue;
    const left = await picturesInGallery(env, fetcher, gallery.upload_set, p.id).catch(() => null);
    if (!left) ok = false;
    for (const pic of left ?? []) {
      if (pic === opts.keep) continue;
      if (await deletePicture(env, fetcher, pic)) opts.gone?.push(pic);
      else ok = false;
    }
  }
  return ok;
}

// A photo's place on Panoramax, gone: the picture alone from a gallery, the
// whole one-photo set of a photo sent before the galleries. A pending photo
// is not on Panoramax, unless an approval failed halfway: then its gallery is
// looked up (leftoversGone). true when nothing is left.
export async function removeFromPanoramax(
  env: GalleryEnv, fetcher: Fetch,
  p: GalleryPhoto & { status: string; panoramax_set: string | null; panoramax_id: string | null },
  gone?: string[],
): Promise<boolean> {
  if (p.panoramax_set && !(await isGallerySet(env, p.panoramax_set))) {
    // A photo sent before the galleries: its own set. Its picture too, by
    // id: the migration may have sent it into a gallery, hidden, without
    // writing the row (worker/scripts/galleries.ts), and the set's delete
    // does not reach it there. A 404 counts as gone.
    if (!(await deleteSet(env, fetcher, p.panoramax_set))) return false;
    return !p.panoramax_id || deletePicture(env, fetcher, p.panoramax_id);
  }
  if (p.panoramax_id) return deletePicture(env, fetcher, p.panoramax_id);
  if (p.status !== 'pending') return true;
  return leftoversGone(env, fetcher, p, { gone });
}
