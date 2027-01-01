// Photo uploads: POST /api/v1/photos and the upload page route.
//
// The browser has already blurred the photo, removed its metadata and made
// three sizes (public/upload.js). The Worker never trusts that: it checks the
// session, the origin, the daily limit, the target, that every file is a
// clean JPEG of the right size and not one already sent, and only then stores
// the photo. A photo larger than 2048 px has a fourth file, up to 4096 px, sent
// first and on its own (uploadLarge). They all wait in the private bucket
// pictures-staging until a moderator approves the photo, which sends the
// largest one into the gallery of its station or location on our Panoramax
// server (src/galleries.ts). The D1 row is written first, so a failure halfway is
// always traceable and cleaned up.
//
// Closed (503) until sign-in is on, the Panoramax token exists and the
// staging bucket is bound, so this can ship before uploads open.
import { isCleanJpeg, jpegSize } from '../public/jpeg.js';
import { currentUser, loginEnabled, page, type AuthEnv, type Db, type Waiter } from './auth.ts';
import { SENDING, apiCaller, type ApiSigner } from './tokens.ts';
import { PANORAMAX_URL, type Lang } from './pages.ts';
import { distanceM, FAR_M, PUBLIC_SQL, STATION_ID } from './types.ts';
import { TURNSTILE_ACTION, presetLocation, presetSocket, presetStation, uploadPage } from './upload.ts';
import { allowed, type RateEnv } from './ratelimit.ts';
import {
  INCOMING, LARGE, RELOCATING_IDS_SQL, incomingKey, largeKey, markRelocating, pictureThere, stagedKeys,
} from './galleries.ts';
import { isPart, type Part } from './categories.ts';
import { LOCATION_ID } from './locations.ts';
import { warn } from './tasks.ts';
import {
  DAILY_MANUAL_LIMIT, manualStationId, presetNewStation, validateManualStation, type ManualStationInput,
} from './addstation.ts';
import { MANUAL_CHANGED_SQL } from './sites.ts';

// The slice of R2 used here, so the tests typecheck under Node.
export interface Bucket {
  put(key: string, value: Uint8Array, options?: {
    httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string>;
    // Refused (null) unless the file there is this one, or, with '*', there is none.
    onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string };
  }): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
  head(key: string): Promise<{ etag?: string; customMetadata?: Record<string, string> } | null>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  list(options: { prefix: string; cursor?: string }): Promise<{
    objects: { key: string; uploaded: Date }[]; truncated: boolean; cursor?: string;
  }>;
}

export interface PhotoEnv extends AuthEnv, RateEnv {
  STAGING?: Bucket;
  PANORAMAX_TOKEN?: string;
  PANORAMAX_URL?: string;
  // Cache purge on pictures.* when swapping a main photo.
  CF_ZONE_ID?: string;
  CF_CACHE_PURGE_TOKEN?: string;
  // Turnstile on the upload form. Both are Worker secrets: the site key is
  // public in the page, but it is a Cloudflare resource id and stays out of
  // the repository.
  TURNSTILE_SITEKEY?: string;
  TURNSTILE_SECRET?: string;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export { PANORAMAX_URL };
// Per person and UTC day. Contributors are moderated anyway; the cap keeps a
// runaway script or a stolen session from filling the queue.
export const DAILY_LIMIT: Record<string, number> = { contributor: 50 };
export const DAILY_LIMIT_OTHERS = 500;

// Longest side and largest file for each size the page makes. `large` is the
// one only Panoramax gets, and only for a photo that is larger than `full`.
const SIZES = {
  large: { max: 4096, bytes: 6_000_000 },
  full: { max: 2048, bytes: 6_000_000 },
  main: { max: 1024, bytes: 2_000_000 },
  thumb: { max: 400, bytes: 500_000 },
} as const;
type SizeName = keyof typeof SIZES;
const FORM_SIZES = ['full', 'main', 'thumb'] as const;
export const MAX_BODY = 9_000_000;
const MIN_SIDE = 100;

export const uploadsOpen = (env: PhotoEnv) =>
  loginEnabled(env) && Boolean(env.PANORAMAX_TOKEN && env.STAGING && env.TURNSTILE_SITEKEY && env.TURNSTILE_SECRET);

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const SITE_HOST = 'olhaoposto.ocarroeletrico.com';

// Turnstile's answer for this token. Tokens are single use and last 300 s;
// the hostname and action stop a token made for another site or form.
export async function turnstileOk(
  env: PhotoEnv, fetcher: Fetch, token: unknown, ip: string | null, action: string = TURNSTILE_ACTION,
): Promise<boolean> {
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  const body = new FormData();
  body.append('secret', env.TURNSTILE_SECRET ?? '');
  body.append('response', token);
  if (ip) body.append('remoteip', ip);
  try {
    const r = await fetcher(SITEVERIFY, { method: 'POST', body, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return false;
    const out = await r.json() as { success?: boolean; hostname?: string; action?: string };
    return out.success === true && out.hostname === SITE_HOST && out.action === action;
  } catch {
    return false;
  }
}

export async function uploadHtml(lang: Lang, request: Request, env: PhotoEnv, headers: Record<string, string>) {
  const enabled = loginEnabled(env);
  // A D1 hiccup reads as signed out, never as a 500.
  const user = enabled ? await currentUser(request, env).catch(() => null) : null;
  const sending = uploadsOpen(env);
  const params = new URL(request.url).searchParams;
  const newStation = presetNewStation(params);
  const station = newStation ? null : presetStation(params.get('posto'));
  const socket = station ? presetSocket(params.get('tomada')) : null;
  const location = newStation ? null : presetLocation(params.get('local'));
  return page(lang, uploadPage(lang, {
    user, enabled, sending, sitekey: sending ? env.TURNSTILE_SITEKEY : undefined, station, socket, location, newStation,
  }), 200, headers);
}

const reply = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

export type PhotoKind = 'photo' | 'plate';

export interface PhotoMeta {
  station: string;
  target: string;
  // Brand-new manual station created atomically with this photo: mutually
  // exclusive with an existing `station`.
  new_station?: ManualStationInput;
  // `plate`: a charger's rating plate, of the station in general (never a socket).
  kind: PhotoKind;
  // «Local» (src/categories.ts): the hub or station area the station is in,
  // and what of it the photo shows. Both null for any other photo.
  location: string | null;
  part: Part | null;
  taken_at: string | null;
  exif_lat: number | null;
  exif_lon: number | null;
  // What uploadLarge answered for this photo's 4096 px file.
  large?: string;
}

const SAME_FILE = /UNIQUE constraint failed: photos\.(full|large)_sha256/;
const LARGE_TOKEN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// The Panoramax tag of a location photo, next to OlhaOPosto|site (which the
// viewer's links and the merges of stations under construction read).
export { LOCATION_TAG } from './galleries.ts';

const TAKEN_AT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})([+-]\d{2}:\d{2}|Z)?$/;
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// The JSON part of the upload. Both consents must be true; the rest is
// checked for shape here and against D1 later.
export function parseMeta(raw: unknown, now = new Date()): PhotoMeta | string {
  if (typeof raw !== 'string' || raw.length > 2000) return 'bad_meta';
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(raw);
  } catch {
    return 'bad_meta';
  }
  if (!m || typeof m !== 'object') return 'bad_meta';
  if (m.license !== true || m.no_people !== true) return 'consent_required';
  if (m.kind != null && m.kind !== 'photo' && m.kind !== 'plate') return 'bad_meta';
  const kind: PhotoKind = m.kind === 'plate' ? 'plate' : 'photo';
  let newStation: ManualStationInput | undefined;
  let station = '';
  let target = '';
  let location: string | null = null;
  let part: Part | null = null;
  if (m.new_station != null) {
    if (m.station != null || m.target != null || m.location != null || m.part != null) return 'bad_target';
    if (typeof m.new_station !== 'object' || Array.isArray(m.new_station)) return 'bad_station';
    const raw = m.new_station as Record<string, unknown>;
    const v = validateManualStation({ name: raw.name, ref: raw.ref ?? '', lat: raw.lat, lon: raw.lon });
    if (typeof v === 'string') return v === 'outside' ? 'station_outside' : 'bad_station';
    newStation = v;
  } else {
    if (typeof m.station !== 'string' || !STATION_ID.test(m.station)) return 'bad_target';
    if (typeof m.target !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(m.target)) return 'bad_target';
    station = m.station;
    target = m.target;
    // A plate goes on the station: a station can have several chargers, and
    // the NAP does not say which socket is on which.
    if (kind === 'plate' && target !== station) return 'bad_target';
    // A location photo: of the location as a whole, taken at one of its
    // stations (the target is that station, never a socket or a plate).
    if (m.location != null) {
      if (typeof m.location !== 'string' || !LOCATION_ID.test(m.location)) return 'bad_target';
      if (kind !== 'photo' || target !== station) return 'bad_target';
      if (!isPart(m.part)) return 'bad_meta';
      location = m.location;
      part = m.part;
    } else if (m.part != null) {
      return 'bad_meta';
    }
  }
  let taken: string | null = null;
  if (m.taken_at != null) {
    if (typeof m.taken_at !== 'string' || !TAKEN_AT.test(m.taken_at)) return 'bad_meta';
    const t = Date.parse(m.taken_at.length === 19 ? `${m.taken_at}Z` : m.taken_at);
    // A day of slack for a camera clock in another time zone.
    if (!Number.isFinite(t) || t > now.getTime() + 86_400_000 || t < Date.UTC(2000, 0, 1)) return 'bad_meta';
    taken = m.taken_at;
  }
  const lat = num(m.exif_lat);
  const lon = num(m.exif_lon);
  if ((m.exif_lat != null || m.exif_lon != null) && (lat === null || lon === null)) return 'bad_meta';
  if (lat !== null && lon !== null && (Math.abs(lat) > 90 || Math.abs(lon) > 180)) return 'bad_meta';
  const out: PhotoMeta = { station, target, kind, location, part, taken_at: taken, exif_lat: lat, exif_lon: lon };
  if (newStation) out.new_station = newStation;
  if (m.large != null) {
    if (typeof m.large !== 'string' || !LARGE_TOKEN.test(m.large)) return 'bad_large';
    out.large = m.large;
  }
  return out;
}

// One size: a clean JPEG whose longest side fits.
export function checkImage(bytes: Uint8Array, size: SizeName): { width: number; height: number } | null {
  if (bytes.length > SIZES[size].bytes || !isCleanJpeg(bytes)) return null;
  const s = jpegSize(bytes);
  if (!s) return null;
  const long = Math.max(s.width, s.height);
  if (long > SIZES[size].max || Math.min(s.width, s.height) < 1 || long < Math.min(MIN_SIDE, SIZES[size].max)) return null;
  return s;
}

// The three sizes must be the same picture: the same shape, within rounding.
export function sameShape(a: { width: number; height: number }, b: { width: number; height: number }): boolean {
  return Math.abs(a.width / a.height - b.width / b.height) < 0.02 * (a.width / a.height) + 2 / Math.min(b.width, b.height);
}

type Shape = { width: number; height: number };
type FormSize = (typeof FORM_SIZES)[number];
const refused = (status: number, error: string) => ({ status, error });

// The three files of a form, each checked, and all the same picture. Also what
// the moderators' blurring sends (src/blur.ts).
export async function readSizes(
  form: FormData,
): Promise<{ files: Record<FormSize, Uint8Array>; shapes: Record<FormSize, Shape> } | { status: number; error: string }> {
  const files = {} as Record<FormSize, Uint8Array>;
  const shapes = {} as Record<FormSize, Shape>;
  for (const name of FORM_SIZES) {
    const f = form.get(name);
    if (!f || typeof f === 'string') return refused(400, 'bad_photo');
    if (f.size > SIZES[name].bytes) return refused(413, 'too_large');
    files[name] = new Uint8Array(await f.arrayBuffer());
    const s = checkImage(files[name], name);
    if (!s) return refused(400, 'bad_photo');
    shapes[name] = s;
  }
  if (!sameShape(shapes.full, shapes.main) || !sameShape(shapes.full, shapes.thumb)) return refused(400, 'bad_photo');
  return { files, shapes };
}

// The larger file uploadLarge kept under this token: sent by the same person,
// and the same picture as far as can be told here (public/moderation.js
// compares what they show).
export async function sentLarge(
  env: PhotoEnv, token: string, userId: string, full: Shape,
): Promise<{ sha256: string } | { status: number; error: string }> {
  if (!LARGE_TOKEN.test(token)) return refused(400, 'bad_large');
  const found = await env.STAGING!.head(incomingKey(token)).catch(() => undefined);
  if (found === undefined) return refused(502, 'upload_failed');
  const sent = found?.customMetadata;
  if (!sent || sent.user !== userId) return refused(400, 'bad_large');
  if (!sameShape({ width: Number(sent.width), height: Number(sent.height) }, full)) return refused(400, 'bad_photo');
  return { sha256: sent.sha256 };
}

interface StationTarget {
  lat: number;
  lon: number;
  status: string;
  evse_id: string | null;
}

// A public station, or one that left the NAP but keeps its page.
async function findTarget(env: PhotoEnv, meta: PhotoMeta): Promise<StationTarget | null> {
  const db = env.DB;
  const row = await db.prepare(
    `SELECT lat, lon, status, location_id, area_id FROM stations WHERE id = ? AND status IN ${PUBLIC_SQL}`,
  ).bind(meta.station).first<{ lat: number; lon: number; status: string; location_id: string | null; area_id: string | null }>();
  if (!row) return null;
  const station = { lat: row.lat, lon: row.lon, status: row.status };
  // A location photo: the station must be in that location (its hub, or its
  // station area).
  if (meta.location) return meta.location === row.location_id || meta.location === row.area_id ? { ...station, evse_id: null } : null;
  if (meta.target === meta.station) return { ...station, evse_id: null };
  const socket = await db.prepare(
    'SELECT evse_id FROM evses WHERE station_id = ? AND evse_compact = ? LIMIT 1',
  ).bind(meta.station, meta.target).first<{ evse_id: string }>();
  return socket ? { ...station, evse_id: socket.evse_id } : null;
}

export async function readCappedBody(request: Request, max: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

// POST /api/v1/photos/large: the 4096 px file of a photo about to be sent, as
// the whole body. Answers { large }, the token the photo's `meta` then carries.
// On its own because of the 10 ms of CPU of the Free plan: in the form with the
// other three it took about 10 ms by itself, most of it in formData()
// (Docs/cloudflare.md, *Página de envio*). It waits in incoming/, not under a
// photo id, so a photo in the queue never changes after a moderator saw it; one
// whose photo never came is deleted by the cron (sweepIncoming).
export async function uploadLarge(request: Request, env: PhotoEnv, now = new Date()): Promise<Response> {
  if (!env.STAGING) return reply(503, { error: 'uploads_closed' });
  const caller = await apiCaller(request, env, SENDING, now);
  if ('error' in caller) return reply(caller.status, { error: caller.error });
  // A moderator who blurs a published photo needs it with uploads closed too
  // (src/blur.ts).
  if (!uploadsOpen(env) && caller.user.role !== 'moderator' && caller.user.role !== 'admin') return reply(503, { error: 'uploads_closed' });
  // Its own count: the same limit as the photos, without halving theirs.
  const ip = request.headers.get('cf-connecting-ip');
  if (!(await allowed(env.UPLOAD_LIMIT, `large:${caller.user.id}`)) || (ip && !(await allowed(env.UPLOAD_LIMIT, `large-ip:${ip}`)))) {
    return reply(429, { error: 'too_fast' });
  }
  if (Number(request.headers.get('content-length') ?? 0) > SIZES.large.bytes) return reply(413, { error: 'too_large' });
  const bytes = await readCappedBody(request, SIZES.large.bytes);
  if (bytes === null) return reply(413, { error: 'too_large' });
  const shape = checkImage(bytes, 'large');
  // No larger than `full`: there is nothing to gain from it.
  if (!shape || Math.max(shape.width, shape.height) <= SIZES.full.max) return reply(400, { error: 'bad_photo' });
  const large = crypto.randomUUID();
  try {
    await env.STAGING!.put(incomingKey(large), bytes, {
      httpMetadata: { contentType: 'image/jpeg' },
      customMetadata: { user: caller.user.id, width: String(shape.width), height: String(shape.height), sha256: await sha256(bytes) },
    });
  } catch {
    return reply(502, { error: 'upload_failed' });
  }
  return reply(201, { large });
}

// `signedIn` is for callers that have already checked who is sending (the
// MCP server, src/mcp.ts, with an OAuth grant or a token): everything after
// the sign-in check is the same.
export async function submitPhoto(
  request: Request, env: PhotoEnv, ctx: Waiter, fetcher: Fetch = fetch, now = new Date(),
  signedIn?: ApiSigner,
): Promise<Response> {
  if (!uploadsOpen(env)) return reply(503, { error: 'uploads_closed' });
  // A bearer token that may send (scripts, agents and the app, src/tokens.ts), or
  // the session cookie from our own upload page. The cookie is SameSite=Lax,
  // which still lets another site post a form here; apiCaller's origin check
  // closes that, as on /auth/logout.
  const caller = signedIn ?? await apiCaller(request, env, SENDING, now);
  if ('error' in caller) return reply(caller.status, { error: caller.error });
  const { user, viaToken } = caller;
  // Before the body is read: a burst of uploads from one account or IP is a script.
  const ip = request.headers.get('cf-connecting-ip');
  if (!(await allowed(env.UPLOAD_LIMIT, user.id)) || (ip && !(await allowed(env.UPLOAD_LIMIT, `ip:${ip}`)))) {
    return reply(429, { error: 'too_fast' });
  }
  const rawLength = request.headers.get('content-length');
  if (rawLength !== null) {
    const length = Number(rawLength);
    if (!Number.isFinite(length) || length < 0 || length > MAX_BODY) return reply(413, { error: 'too_large' });
  }
  const body = await readCappedBody(request, MAX_BODY);
  if (body === null) return reply(413, { error: 'too_large' });

  let form: FormData;
  try {
    form = await new Response(body, { headers: request.headers }).formData();
  } catch {
    return reply(400, { error: 'bad_form' });
  }
  // Before anything is read or written: the cheap checks above stop most
  // junk, this one stops scripts with a stolen or scripted session. A token
  // is the person's own say-so that a program sends for them: no Turnstile,
  // the same limits and checks on the files.
  if (!viaToken && !(await turnstileOk(env, fetcher, form.get('turnstile'), request.headers.get('cf-connecting-ip')))) {
    return reply(403, { error: 'turnstile' });
  }
  const meta = parseMeta(form.get('meta'), now);
  if (typeof meta === 'string') return reply(400, { error: meta });

  const read = await readSizes(form);
  if ('error' in read) return reply(read.status, { error: read.error });
  const { files, shapes } = read;
  let largeSha: string | null = null;
  if (meta.large) {
    const sent = await sentLarge(env, meta.large, user.id, shapes.full);
    if ('error' in sent) return reply(sent.status, { error: sent.error });
    largeSha = sent.sha256;
  }

  const target: StationTarget | null = meta.new_station
    ? { lat: meta.new_station.lat, lon: meta.new_station.lon, status: 'active', evse_id: null }
    : await findTarget(env, meta);
  if (!target) return reply(400, { error: 'bad_target' });
  // The same file sent twice (a double tap, a retried request). Panoramax
  // would refuse it on approval anyway; this says so now.
  const sha = await sha256(files.full);
  const twin = await env.DB.prepare(
    // The status list is the unique index's (migration 0031).
    `SELECT 1 AS x FROM photos WHERE full_sha256 = ? AND status IN ('uploading', 'pending', 'published', 'hidden') LIMIT 1`,
  ).bind(sha).first();
  if (twin) return reply(409, { error: 'duplicate' });

  const dayStart = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
  const dailyLimit = DAILY_LIMIT[user.role] ?? DAILY_LIMIT_OTHERS;
  const count = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM photos WHERE uploader_id = ? AND created_at >= ?',
  ).bind(user.id, dayStart).first<{ n: number }>();
  if ((count?.n ?? 0) >= dailyLimit) return reply(429, { error: 'daily_limit' });

  const id = crypto.randomUUID();
  const createdAt = now.toISOString();
  const distance = meta.exif_lat !== null && meta.exif_lon !== null
    ? Math.round(distanceM(meta.exif_lat, meta.exif_lon, target.lat, target.lon))
    : null;
  const evse = meta.new_station || meta.target === meta.station ? null : meta.target;
  // Moderators and admins publish directly: in the queue they would approve
  // their own photo anyway. Trusted accounts publish directly on an active
  // station, unless the photo's GPS says it was taken elsewhere. No GPS does
  // not hold it back: phones remove it before the page gets the file (Android's
  // photo picker, iOS for a photo taken from the page). Everything else
  // goes to the moderation queue.
  const staff = user.role === 'moderator' || user.role === 'admin';
  const autoApprove = staff || (user.role === 'trusted'
    && target.status === 'active'
    && (distance === null || distance <= FAR_M));
  // The first write. When D1 refuses it (the daily write limit of the Free
  // plan, an outage) nothing exists yet in staging or Panoramax: say so with
  // its own code instead of a bare 500, so the sender knows to retry later.
  let createdStationId: string | null = null;
  if (meta.new_station) {
    // Create the manual station as 'uploading' alongside the photo row in one
    // transaction: invisible everywhere until the R2 upload finishes and the
    // finalization batch flips both to 'active' / 'pending' together.
    const ns = meta.new_station;
    for (let tries = 0; tries < 3; tries++) {
      const sid = manualStationId();
      try {
        const [stIns, phIns] = await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO stations (id, name, lat, lon, source, status, codes, added_by, added_at, updated_at)
             SELECT ?1, ?2, ?3, ?4, 'manual', 'uploading', ?5, ?6, ?7, ?7
              WHERE (SELECT COUNT(*) FROM stations WHERE source = 'manual' AND added_by = ?6 AND added_at >= ?8 AND status != 'failed') < ?9
                AND (SELECT COUNT(*) FROM photos WHERE uploader_id = ?6 AND created_at >= ?8) < ?10`,
          ).bind(sid, ns.name, ns.lat, ns.lon, ns.ref, user.id, createdAt, dayStart, DAILY_MANUAL_LIMIT, dailyLimit),
          env.DB.prepare(
            `INSERT INTO photos (id, station_id, evse_compact, kind, location_id, part, uploader_id, taken_at, exif_lat, exif_lon, distance_m,
               credit, status, created_at, full_sha256, large_sha256)
             SELECT ?, ?, NULL, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, 'uploading', ?, ?, ?
              WHERE changes() = 1 AND EXISTS (SELECT 1 FROM stations WHERE id = ? AND status = 'uploading')`,
          ).bind(id, sid, meta.kind, user.id, meta.taken_at, meta.exif_lat, meta.exif_lon,
            distance, user.name, createdAt, sha, largeSha, sid),
        ]) as { meta?: { changes?: number } }[];
        if ((stIns?.meta?.changes ?? 0) === 0) {
          const nowCount = await env.DB.prepare(
            'SELECT COUNT(*) AS n FROM photos WHERE uploader_id = ? AND created_at >= ?',
          ).bind(user.id, dayStart).first<{ n: number }>();
          return reply(429, { error: (nowCount?.n ?? 0) >= dailyLimit ? 'daily_limit' : 'station_daily_limit' });
        }
        if ((phIns?.meta?.changes ?? 0) < 1) return reply(503, { error: 'unavailable' });
        createdStationId = sid;
        break;
      } catch (err) {
        if (/UNIQUE constraint failed: stations\.id/.test(String(err))) continue;
        if (SAME_FILE.test(String(err))) return reply(409, { error: 'duplicate' });
        // D1 can reject after the batch commits: release any unstaged
        // reservation so the user can retry without 409 duplicate or a lost cap slot.
        ctx.waitUntil(releaseReservation(env, id, sid));
        return reply(503, { error: 'unavailable' });
      }
    }
    if (!createdStationId) return reply(503, { error: 'unavailable' });
  } else {
    try {
      // The station and daily cap were checked above, but a merge, rejection or
      // concurrent upload may have committed since: re-check both atomically in
      // the writing statement.
      const ins = await env.DB.prepare(
        `INSERT INTO photos (id, station_id, evse_compact, kind, location_id, part, uploader_id, taken_at, exif_lat, exif_lon, distance_m,
           credit, status, created_at, full_sha256, large_sha256)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM stations WHERE id = ? AND status IN ${PUBLIC_SQL})
            AND (SELECT COUNT(*) FROM photos WHERE uploader_id = ? AND created_at >= ?) < ?`,
      ).bind(id, meta.station, evse, meta.kind, meta.location, meta.part, user.id, meta.taken_at, meta.exif_lat, meta.exif_lon,
        distance, user.name, createdAt, sha, largeSha, meta.station, user.id, dayStart, dailyLimit).run() as { meta?: { changes?: number } };
      if ((ins.meta?.changes ?? 0) < 1) {
        const nowCount = await env.DB.prepare(
          'SELECT COUNT(*) AS n FROM photos WHERE uploader_id = ? AND created_at >= ?',
        ).bind(user.id, dayStart).first<{ n: number }>();
        return (nowCount?.n ?? 0) >= dailyLimit
          ? reply(429, { error: 'daily_limit' })
          : reply(400, { error: 'bad_target' });
      }
    } catch (err) {
      // The same file got in a moment ago, or the same larger one with another
      // 2048 px file (photos_full_sha256 and photos_large_sha256 are unique).
      if (SAME_FILE.test(String(err))) return reply(409, { error: 'duplicate' });
      return reply(503, { error: 'unavailable' });
    }
  }

  const staged = stagedKeys(id);
  let published = false;
  let finalized: { meta?: { changes?: number } } | undefined;
  let stagedOk = false;
  let committedAfterError = false;
  try {
    const jpeg = { httpMetadata: { contentType: 'image/jpeg' } };
    await env.STAGING!.put(staged[0], files.main, jpeg);
    await env.STAGING!.put(staged[1], files.thumb, jpeg);
    await env.STAGING!.put(staged[2], files.full, jpeg);
    if (meta.large) {
      const large = await env.STAGING!.get(incomingKey(meta.large));
      if (!large) throw new Error('large file gone');
      await env.STAGING!.put(largeKey(id), new Uint8Array(await large.arrayBuffer()), jpeg);
    }
    stagedOk = true;
    // One transaction: activate a brand-new manual station (and bump the map
    // marker) together with the guarded photo finalization and licence
    // acceptance. For an existing station, it may have been merged or rejected
    // while the files were written; its current status decides in the same
    // statement.
    const pendingStmt = env.DB.prepare(
      `UPDATE photos SET status = 'pending'
        WHERE id = ? AND status = 'uploading'
          AND EXISTS (SELECT 1 FROM stations s WHERE s.id = photos.station_id AND s.status IN ${PUBLIC_SQL})`,
    ).bind(id);
    const licenseStmt = env.DB.prepare(
      'UPDATE users SET license_accepted_at = COALESCE(license_accepted_at, ?) WHERE id = ?',
    ).bind(createdAt, user.id);
    if (createdStationId) {
      const out = await env.DB.batch([
        env.DB.prepare(
          `UPDATE stations SET status = 'active'
            WHERE id = ? AND status = 'uploading'
              AND EXISTS (SELECT 1 FROM photos WHERE id = ? AND station_id = stations.id AND status = 'uploading')`,
        ).bind(createdStationId, id),
        env.DB.prepare(MANUAL_CHANGED_SQL),
        pendingStmt,
        licenseStmt,
      ]) as { meta?: { changes?: number } }[];
      finalized = out[2];
    } else {
      const out = await env.DB.batch([pendingStmt, licenseStmt]) as { meta?: { changes?: number } }[];
      finalized = out[0];
    }
  } catch {
    // If staging succeeded and D1 threw after committing finalization, confirm
    // the committed row and return 201 instead of stranding the caller with 502.
    if (stagedOk) {
      const confirmed = await env.DB.prepare('SELECT status, station_id FROM photos WHERE id = ?')
        .bind(id).first<{ status: string; station_id: string }>().catch(() => null);
      if (confirmed?.status === 'pending' && (!createdStationId || confirmed.station_id === createdStationId)) {
        committedAfterError = true;
      }
    }
    if (!committedAfterError) {
      ctx.waitUntil(cleanUp(env, staged, id, createdStationId));
      return reply(502, { error: 'upload_failed' });
    }
  }
  if (!committedAfterError && (finalized?.meta?.changes ?? 0) < 1) {
    ctx.waitUntil(cleanUp(env, staged, id, createdStationId));
    return reply(400, { error: 'bad_target' });
  }
  if (meta.large) ctx.waitUntil(env.STAGING!.delete(incomingKey(meta.large)).catch(warn(`upload: delete incoming ${id}`)));
  // Published at once: approved as a moderator would, by the sender
  // (src/moderation.ts), into the gallery of its station or location. When
  // that fails, the photo stays pending and the queue approves it later.
  if (autoApprove) {
    try {
      const { approvePhoto } = await import('./moderation.ts');
      const r = await approvePhoto(env, fetcher, id, user.id, now);
      published = r === 'approve' || r === 'main' || r === 'publish';
      if (!published) console.warn(`upload: direct publish ${id} left pending: ${r}`);
    } catch (err) {
      // A D1 refusal halfway (ApprovalError): still pending.
      warn(`upload: direct publish ${id}`)(err);
    }
  }
  const bodyOut: Record<string, unknown> = { id, status: published ? 'published' : 'pending' };
  if (createdStationId) bodyOut.station = createdStationId;
  return reply(201, bodyOut);
}

const sha256 = async (bytes: Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');

// Uploads that died halfway leave their files in pictures-staging: a row
// still 'uploading' (the request was killed) or 'failed' whose cleanUp
// could not delete. An upload is 'uploading' only for the seconds of its
// request, so an hour old is dead. 'pending' is never touched: those files
// wait for moderation. The 6-hour cron sweeps a few per run, within a
// window of days. A cursor in import_state (created_at, then id) moves past
// each batch once its delete went through: a cleaned row is never read again,
// and a failed delete leaves the cursor where it was, for the next run.
export const SWEEP_BATCH = 20;
const SWEEP_CURSOR = 'staging_swept';
const SWEEP_AFTER_MS = 60 * 60_000;
const SWEEP_WINDOW_MS = 3 * 24 * 60 * 60_000;

// Durable cleanup backlog in import_state for rejected/removed photos whose
// private STAGING copies could not be deleted during the request (e.g. R2 blip).
export const STAGING_STALE_PREFIX = 'staging_stale:';
const STAGING_STALE_END = 'staging_stale;';

export async function sweepStaging(env: Pick<PhotoEnv, 'DB' | 'STAGING'>, now = new Date()): Promise<number> {
  if (!env.STAGING) return 0;
  const before = new Date(now.getTime() - SWEEP_AFTER_MS).toISOString();
  const after = new Date(now.getTime() - SWEEP_WINDOW_MS).toISOString();
  const d = env.DB as unknown as { prepare(sql: string): { bind(...v: unknown[]): {
    all<T>(): Promise<{ results: T[] }>; first<T>(): Promise<T | null>; run(): Promise<unknown> } } };
  let swept = 0;

  // 1. Drain failed staging deletes from rejected photos (moderation.ts).
  const { results: stale } = await d.prepare(
    `SELECT key FROM import_state WHERE key >= ?1 AND key < ?2 ORDER BY key LIMIT ?3`,
  ).bind(STAGING_STALE_PREFIX, STAGING_STALE_END, SWEEP_BATCH).all<{ key: string }>();
  if (stale.length) {
    const staleIds = stale.map((r) => r.key.slice(STAGING_STALE_PREFIX.length)).filter(Boolean);
    if (staleIds.length) await env.STAGING.delete(staleIds.flatMap(stagedKeys));
    const keys = stale.map((r) => r.key);
    await d.prepare(`DELETE FROM import_state WHERE key IN (${keys.map(() => '?').join(', ')})`).bind(...keys).run();
    swept += staleIds.length;
  }

  // 2. Sweep abandoned uploading/failed uploads past the grace window.
  const saved = (await d.prepare(`SELECT value FROM import_state WHERE key = ?`)
    .bind(SWEEP_CURSOR).first<{ value: string }>())?.value.split('|');
  // Past the window, the cursor no longer matters: start at the window.
  const [fromAt, fromId] = saved && saved[0] > after ? [saved[0], saved[1] ?? ''] : [after, '\uffff'];
  const { results } = await d.prepare(
    `SELECT id, station_id, created_at FROM photos WHERE status IN ('uploading', 'failed') AND created_at >= ?1 AND created_at < ?2
        AND (created_at > ?1 OR id > ?3)
      ORDER BY created_at, id LIMIT ?4`,
  ).bind(fromAt, before, fromId, SWEEP_BATCH).all<{ id: string; station_id: string; created_at: string }>();
  if (!results.length) return swept;
  const ids = results.map((r) => r.id);
  const stationIds = [...new Set(results.map((r) => r.station_id))];
  await d.prepare(
    `UPDATE photos SET status = 'failed' WHERE status = 'uploading' AND id IN (${ids.map(() => '?').join(', ')})`,
  ).bind(...ids).run();
  if (stationIds.length) {
    await d.prepare(
      `UPDATE stations SET status = 'failed' WHERE status = 'uploading' AND id IN (${stationIds.map(() => '?').join(', ')})`,
    ).bind(...stationIds).run();
  }
  // Only rows that are failed now lose their files. A failed row cannot become pending.
  const { results: gone } = await d.prepare(
    `SELECT id FROM photos WHERE status = 'failed' AND id IN (${ids.map(() => '?').join(', ')})`,
  ).bind(...ids).all<{ id: string }>();
  if (gone.length) await env.STAGING.delete(gone.flatMap((r) => stagedKeys(r.id)));
  const last = results[results.length - 1];
  await d.prepare(
    `INSERT INTO import_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).bind(SWEEP_CURSOR, `${last.created_at}|${last.id}`).run();
  return swept + gone.length;
}

// The files under a prefix that are over an hour old, a page of the listing (up
// to 1000, as many as one delete takes) at a time: every page, so files that
// have to stay never hide the ones after them.
export async function* oldFiles(bucket: Bucket, prefix: string, now: Date): AsyncGenerator<string[]> {
  for (let cursor: string | undefined, more = true; more;) {
    const page = await bucket.list({ prefix, cursor });
    const old = page.objects.filter((o) => o.uploaded.getTime() < now.getTime() - SWEEP_AFTER_MS).map((o) => o.key);
    if (old.length) yield old;
    cursor = page.cursor;
    more = page.truncated && Boolean(cursor);
  }
}

// 4096 px files whose photo never came (uploadLarge): a send that failed after
// it, or a closed tab. The photo follows within seconds, so an hour is dead.
export async function sweepIncoming(env: Pick<PhotoEnv, 'STAGING'>, now = new Date()): Promise<number> {
  if (!env.STAGING) return 0;
  let swept = 0;
  for await (const dead of oldFiles(env.STAGING, INCOMING, now)) {
    await env.STAGING.delete(dead);
    swept += dead.length;
  }
  return swept;
}

// The 4096 px copies of photos Panoramax already has: it keeps the file, so ours
// goes and it is stored once. Never on our word alone: Panoramax is asked, and
// a photo it does not have (an approval or a move that failed halfway) is sent
// again from this very copy (markRelocating). Only an hour after the approval,
// when no other one of the same photo can still be taking the picture out
// (approvePhoto), and only in the gallery of where the photo is now, with no
// move left halfway. Also whatever is left of a photo that was removed: a move
// running at that moment may have written its copy back.
export const SWEEP_LARGE_BATCH = 10; // One request each, of the 50 of the Free plan the cron shares.
export async function sweepLarge(
  env: Pick<PhotoEnv, 'DB' | 'STAGING' | 'PANORAMAX_TOKEN' | 'PANORAMAX_URL'>, fetcher: Fetch = fetch, now = new Date(),
): Promise<number> {
  if (!env.STAGING) return 0;
  const d = env.DB as unknown as { prepare(sql: string): { bind(...v: unknown[]): { all<T>(): Promise<{ results: T[] }> } } };
  const before = new Date(now.getTime() - SWEEP_AFTER_MS).toISOString();
  let swept = 0;
  let asked = 0;
  for await (const old of oldFiles(env.STAGING, LARGE, now)) {
    const { results } = await d.prepare(
      `SELECT p.id, p.status, p.panoramax_id FROM photos p
         LEFT JOIN galleries g ON g.kind = CASE WHEN p.location_id IS NULL THEN 'station' ELSE 'location' END
                              AND g.ref = COALESCE(p.location_id, p.station_id)
        WHERE p.id IN (SELECT value FROM json_each(?1))
          AND (p.status IN ('removed', 'failed')
               OR (p.status = 'published' AND p.approved_at < ?2 AND p.panoramax_id IS NOT NULL
                   AND p.panoramax_set = g.upload_set AND p.id NOT IN (${RELOCATING_IDS_SQL})))`,
    ).bind(JSON.stringify(old.map((k) => k.slice(LARGE.length, -'.jpg'.length))), before)
      .all<{ id: string; status: string; panoramax_id: string }>();
    const done: string[] = [];
    for (const p of results) {
      if (p.status === 'published') {
        if (asked >= SWEEP_LARGE_BATCH) continue;
        asked++;
        const there = await pictureThere(env, fetcher, p.panoramax_id);
        if (there === false) await markRelocating(env, p.id);
        if (!there) continue;
      }
      done.push(largeKey(p.id));
    }
    if (done.length) await env.STAGING.delete(done);
    swept += done.length;
  }
  return swept;
}

async function releaseReservation(env: PhotoEnv, photoId: string, stationId: string) {
  await env.DB.prepare(`UPDATE photos SET status = 'failed' WHERE id = ? AND status = 'uploading'`).bind(photoId).run()
    .catch(warn(`upload: release photo ${photoId}`));
  await env.DB.prepare(`UPDATE stations SET status = 'failed' WHERE id = ? AND status = 'uploading'`).bind(stationId).run()
    .catch(warn(`upload: release station ${stationId}`));
}

async function cleanUp(env: PhotoEnv, staged: string[], id: string, stationId: string | null = null) {
  // D1 can reject after a batch commits on a connection drop: require a
  // confirmed disposable status before deleting staged files. If the status
  // read fails, defer to sweepStaging rather than deleting files of a committed photo.
  let current: { status: string } | null;
  try {
    current = await env.DB.prepare('SELECT status FROM photos WHERE id = ?').bind(id).first<{ status: string }>();
  } catch (err) {
    warn(`upload: read status for cleanup ${id}`)(err);
    return;
  }
  if (!current || (current.status !== 'uploading' && current.status !== 'failed')) return;
  await env.STAGING!.delete(staged).catch(warn(`upload: delete staged ${id}`));
  await env.DB.prepare(`UPDATE photos SET status = 'failed' WHERE id = ? AND status = 'uploading'`).bind(id).run()
    .catch(warn(`upload: mark ${id} failed`));
  if (stationId) {
    await env.DB.prepare(`UPDATE stations SET status = 'failed' WHERE id = ? AND status = 'uploading'`).bind(stationId).run()
      .catch(warn(`upload: mark station ${stationId} failed`));
  }
}
