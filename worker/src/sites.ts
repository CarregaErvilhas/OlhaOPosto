// The sites of the home page map (GET /api/v1/sites, Docs/arquitetura.md,
// *API e site*): one point per location (the top level a station sits in,
// stations.location_id) and one per public station in no location.
//
// Never built per request: D1 Free stops every query once a day reads 5
// million rows (Docs/cloudflare.md, section 4), and a build reads the whole
// stations table. The hourly cron writes the JSON to R2, only when something it
// depends on changed, and the route serves that copy, kept a few minutes in
// this data centre's Cache API.
import { buildNoPhotoFacets, hasMainOf, type Env } from './data.ts';
import { memoUrl } from './memo.ts';
import { askedAt, missionList, openAsks, type Asked } from './missions.ts';
import { LISTED_SQL, PUBLIC_SQL, standing, unconfirmed } from './types.ts';

// The cron of wrangler.json that refreshes the file; any other runs the tasks
// of scheduled() (src/index.ts). A few minutes after the import, at 23.
export const SITES_CRON = '30 * * * *';
// The run of this hour (UTC) builds whatever the fingerprint says, so a change
// it cannot see lasts a day at most.
export const FORCED_HOUR = 4;
// In the `pictures` bucket, which pictures.ocarroeletrico.com serves whole. A
// static photo link is <target>.jpg and a target has no slash (STATION_ID), so
// these keys can never be one.
export const SITES_KEY = '_internal/map/sites.json';
// The trip game's list (src/missions.ts), from the same build.
export const MISSIONS_KEY = '_internal/map/missions.json';
export const FACETS_KEY = '_internal/nophoto/facets.json';
const TTL = 300;

export type Site = [
  id: string, lat: number, lon: number, stations: number, photo: 0 | 1, name: string | null,
  state?: 'unconfirmed' | null,
  // The stations of this point with a question still open (openAsks, src/missions.ts).
  asks?: string[],
];

export type SitesEnv = Env & { PICTURES?: unknown };

// Every listed station (including those under construction, so visitors can
// find them on the map and upload photos), and every active location, areas
// included. Two scans grouped here: joining and grouping in SQL read about
// twice the rows. Also carries municipality/opc/operator so the "sem
// foto" facets are built from the same pass with zero extra D1 reads, and the
// questions, for the trip game's list and the map's ring.
const STATIONS_SQL = `
SELECT s.id, s.name, s.address, s.code, s.lat, s.lon, s.location_id, s.municipality, s.opc, s.operator, s.osm_ref, ${hasMainOf('s.id')} AS photo, s.status, s.lifecycle, s.questions
  FROM stations s
 WHERE s.status IN ${PUBLIC_SQL} AND ${LISTED_SQL}`;
const LOCATIONS_SQL = `
SELECT l.id, l.hub_id, l.level, l.name, l.address, l.municipality, l.osm_element, l.lat, l.lon, ${hasMainOf('l.id')} AS photo
  FROM locations l
 WHERE l.status = 'active'`;

// What the file depends on, in a handful of rows read: every part has an index
// (or is one primary key row), so none of them scans a table.
//   feed      the import's marker, written last: stations, locations and
//             memberships change with a new feed
//   applied   import marker of a run that wrote stations without moving on from
//             its feed (locations rejected), or that changed the questions
//   alias     a merge or a re-key by hand (MERGE_SQL, src/merge.ts)
//   published a main photo published or replaced
//   lost      a main photo that left: moved, hidden or removed
//   hidden    photos hidden now: a hide whose purge failed has no lost_at yet
//   photos    O(1) published-photo counter maintained in import_state by
//             triggers (0039): counts all photos with status = 'published'
//             (including charger plates; all live rows are origin='olhaoposto')
// Not seen until FORCED_HOUR: an import rerun by hand on the same feed, SQL run
// by hand, and a published photo removed within one hour while its purge fails
// (until the 6-hourly retry marks the main as lost, src/takedown.ts).
export const FINGERPRINT_SQL = `
SELECT (SELECT value FROM import_state WHERE key = 'generated_at') AS feed,
       (SELECT value FROM import_state WHERE key = 'stations_applied') AS applied,
       (SELECT MAX(rowid) FROM station_aliases) AS alias,
       (SELECT MAX(published_at) FROM selections WHERE published_at IS NOT NULL) AS published,
       (SELECT MAX(lost_at) FROM selections WHERE lost_at IS NOT NULL) AS lost,
       (SELECT COUNT(*) FROM photos WHERE status = 'hidden') AS hidden,
       -- A manual station added or rejected (src/addstation.ts,
       -- src/manualqueue.ts): its map point appears or goes. A counter, not
       -- updated_at: that is the request's start time, and a delayed request
       -- could commit below an already-built one and stay unseen.
       (SELECT value FROM import_state WHERE key = 'manual_changed') AS manual,
       COALESCE(CAST((SELECT value FROM import_state WHERE key = 'published_photos') AS INTEGER), 0) AS photos`;

// Written in the same transaction right after a manual station insert/reject,
// so the hourly cron always notices it. Guarded by changes() = 1 so a no-op
// (rate limit or stale reject) does not force a full-table map rebuild.
export const MANUAL_CHANGED_SQL =
  `INSERT INTO import_state (key, value) SELECT 'manual_changed', '1' WHERE changes() = 1
     ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1`;
// Bumped when the query or site format changes so the next hourly cron
// rebuilds the R2 file without waiting for FORCED_HOUR.
const SITES_VERSION = 11;
const fingerprintOf = (row: unknown) => JSON.stringify([SITES_VERSION, ...Object.values(row as object)]);

interface Row { id: string; name: string | null; address: string | null; municipality: string | null; lat: number; lon: number; photo: number }
type StationSiteRow = Row & {
  code: string | null; location_id: string | null; opc: string | null; operator: string | null; osm_ref: string | null; status: string; lifecycle: string | null; questions: string | null;
};
type LocationSiteRow = Row & { hub_id: string | null; level: string; osm_element: string | null };

const CODE_RE = /^(?:MOBI-)?[A-Z]{3}-\d{4,5}$/i;
const normLabel = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const hasCityWord = (addr: string, nCity: string) =>
  nCity !== '' && ` ${normLabel(addr)} `.includes(` ${nCity} `);

function isSpecificName(name: string | null | undefined, id: string, code: string | null, nCity: string): name is string {
  const trimmed = name?.trim() || null;
  if (!trimmed) return false;
  const nName = normLabel(trimmed);
  return trimmed !== id
    && (code === null || nName !== normLabel(code))
    && !CODE_RE.test(trimmed)
    && (nCity === '' || nName !== nCity);
}

// Unified display name for any station or location, whatever its source:
// 1. Specific name (not empty, not its bare id/code, not just the municipality).
// 2. Street address (+ municipality when not already inside the address).
// 3. Operator + municipality (plus MOBI.E code when present).
// 4. Bare MOBI.E code + municipality.
// 5. Municipality alone as last resort (unless cityFallback is false), or null.
export function siteLabel(r: {
  id: string; name?: string | null; address?: string | null;
  municipality?: string | null; operator?: string | null; code?: string | null;
}, { cityFallback = true } = {}): string | null {
  const city = r.municipality?.trim() || null;
  const addr = r.address?.trim() || null;
  const op = r.operator?.trim() || null;
  const code = r.code?.trim() || null;
  const name = r.name?.trim() || null;
  const nCity = city ? normLabel(city) : '';
  if (isSpecificName(name, r.id, code, nCity)) return name;
  if (addr && (!nCity || normLabel(addr) !== nCity)) {
    return city && !hasCityWord(addr, nCity) ? `${addr}, ${city}` : addr;
  }
  const tag = code || (name && CODE_RE.test(name) ? name : null);
  if (op) {
    const place = [op, city].filter(Boolean).join(', ');
    return tag ? `${place} (${tag})` : place;
  }
  if (tag) return city ? `${tag}, ${city}` : tag;
  return cityFallback ? city : null;
}

// About a metre.
const round5 = (x: number) => Math.round(x * 1e5) / 1e5;
const site = (r: Row, stations: number, photo: boolean, label: string | null): Site =>
  [r.id, round5(r.lat), round5(r.lon), stations, photo ? 1 : 0, label];

// One site per active location that is some station's location_id, and one per
// station in none (or whose location is not active, so it never drops off the
// map), except those that left their source with no main photo (standing).
// photo: one of the site's stations, the location or one of its station
// areas has a main photo. An unnamed location takes the first of its stations'
// names.
export async function buildSites(
  env: Env, now = new Date(),
): Promise<{ body: string; missionsBody: string; facetsBody: string; fingerprint: string; stats: HomeStats }> {
  // One batch, one snapshot: the fingerprint is of the rows read here, so a
  // change made meanwhile is built by the next run.
  const [mark, stations, locations] = await env.DB.batch(
    [FINGERPRINT_SQL, STATIONS_SQL, LOCATIONS_SQL].map((q) => env.DB.prepare(q)),
  );
  const active = new Map<string, LocationSiteRow>();
  const areaPhoto = new Set<string>();
  // A station in no location may still be the same OSM element as one: it then
  // shows that place's name, not its bare id. The station area comes first.
  const osmNames = new Map<string, string>();
  for (const l of locations.results as LocationSiteRow[]) {
    active.set(l.id, l);
    if (l.hub_id && l.photo) areaPhoto.add(l.hub_id);
    // The feed may leave osm_element out: the id still says it (EST-w123 is
    // way/123, HUB-r123 is relation/123).
    const m = /^(?:HUB|EST)-([wr])(\d+)$/.exec(l.id);
    const element = l.osm_element ?? (m ? `${m[1] === 'r' ? 'relation' : 'way'}/${m[2]}` : null);
    if (element && l.name && (l.level === 'estacao' || !osmNames.has(element))) {
      osmNames.set(element, l.name);
    }
  }
  const sites = new Map<string, Site>();
  const stationNames = new Map<string, string>();
  // Places to confirm are on the map, but do not count as sites to cover until
  // someone photographs one: there may be nothing there.
  let maybe = 0;
  const noPhoto: { municipality: string | null; opc: string | null; operator: string | null }[] = [];
  const asked: Asked[] = [];
  const gone: Site[] = [];
  const cities = new Map<string, string | null>();
  for (const s of stations.results as StationSiteRow[]) {
    // It left its source and nobody photographed it: nothing to show, and
    // nowhere to send anyone. In a location it still counts, as on its page.
    const ghost = !s.photo && !standing(s);
    if (!s.photo && !ghost) {
      noPhoto.push({ municipality: s.municipality, opc: s.opc, operator: s.operator });
    }
    const l = s.location_id ? active.get(s.location_id) : undefined;
    const place = l?.id ?? s.id;
    asked.push(...askedAt(s, place));
    if (!cities.get(place)) cities.set(place, l?.municipality || s.municipality);
    if (!l) {
      if (ghost && !s.questions) continue;
      if (!ghost && !s.photo && unconfirmed(s)) maybe++;
      const nCity = s.municipality?.trim() ? normLabel(s.municipality) : '';
      const specific = isSpecificName(s.name, s.id, s.code?.trim() || null, nCity);
      const borrowed = !specific && s.osm_ref ? osmNames.get(s.osm_ref) ?? null : null;
      const effectiveName = specific ? s.name : (borrowed ?? s.name);
      const at = site(s, 1, !!s.photo, siteLabel({ ...s, name: effectiveName }));
      // Only on these: the map must say so also without the API (light mode).
      if (unconfirmed(s)) at[6] = 'unconfirmed';
      // On no map, only in the trip game: someone asks what is left there.
      if (ghost) gone.push(at);
      else sites.set(s.id, at);
      continue;
    }
    let at = sites.get(l.id);
    // Defer a location's municipality-only fallback until after member station
    // labels have been considered, so an unnamed location inherits a station's
    // name before falling back to just its town.
    if (!at) sites.set(l.id, (at = site(l, 0, !!l.photo || areaPhoto.has(l.id), siteLabel(l, { cityFallback: false }))));
    at[3]++;
    if (s.photo) at[4] = 1;
    const label = siteLabel(s);
    const first = stationNames.get(l.id);
    if (label && (!first || label < first)) stationNames.set(l.id, label);
  }
  for (const [id, name] of stationNames) sites.get(id)![5] ??= name;
  for (const [id, at] of sites) {
    if (at[5] === null) {
      const loc = active.get(id);
      if (loc?.municipality?.trim()) at[5] = loc.municipality.trim();
    }
  }
  for (const { station, place } of openAsks(asked)) {
    const at = sites.get(place);
    if (!at) continue;
    at[6] ??= null;
    at[7] = [...new Set([...(at[7] ?? []), station.id])];
  }
  const sorted = [...sites.values()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const photos = Number((mark.results[0] as { photos?: number } | undefined)?.photos ?? 0);
  let sitesWithPhoto = 0;
  for (const s of sorted) if (s[4] === 1) sitesWithPhoto++;
  return {
    body: JSON.stringify({ generatedAt: now.toISOString(), photos, sites: sorted }),
    missionsBody: missionList(sorted, gone, asked, cities, now),
    facetsBody: JSON.stringify(buildNoPhotoFacets(noPhoto)),
    fingerprint: fingerprintOf(mark.results[0]),
    stats: { photos, sitesWithPhoto, totalSites: sorted.length - maybe },
  };
}

const bucket = (env: SitesEnv) => env.PICTURES as R2Bucket;

// Builds the files and keeps them in R2, with the fingerprint they were built from.
// With `lenient` (a visitor's request) a failed write of the others is logged, not
// thrown: the map is already stored and is what the visitor asked for. They keep
// the old fingerprint, so the next cron run builds again.
export async function writeSites(env: SitesEnv, now = new Date(), lenient = false): Promise<{ body: string; etag: string }> {
  const { body, missionsBody, facetsBody, fingerprint, stats } = await buildSites(env, now);
  const stored = await bucket(env).put(SITES_KEY, body, {
    httpMetadata: { contentType: 'application/json; charset=utf-8', cacheControl: `public, max-age=${TTL}` },
    customMetadata: {
      fingerprint,
      photos: String(stats.photos ?? 0),
      sitesWithPhoto: String(stats.sitesWithPhoto),
      totalSites: String(stats.totalSites),
    },
  });
  try {
    for (const [key, text] of [[MISSIONS_KEY, missionsBody], [FACETS_KEY, facetsBody]]) {
      await bucket(env).put(key, text, {
        httpMetadata: { contentType: 'application/json; charset=utf-8', cacheControl: `public, max-age=${TTL}` },
        customMetadata: { fingerprint },
      });
    }
  } catch (err) {
    if (!lenient) throw err;
    console.error('writeSites: missions or facets write failed:', err);
  }
  return { body, etag: stored.httpEtag };
}

// The hourly cron: builds only when a file is missing, its fingerprint is
// no longer the data's, or at FORCED_HOUR. Says whether it built.
export async function refreshSites(env: SitesEnv, at: Date): Promise<boolean> {
  if (at.getUTCHours() !== FORCED_HOUR) {
    const [built, ...others] = (await Promise.all([SITES_KEY, MISSIONS_KEY, FACETS_KEY].map((key) => bucket(env).head(key))))
      .map((meta) => meta?.customMetadata?.fingerprint);
    if (built && others.every((mark) => mark === built) && built === fingerprintOf(await env.DB.prepare(FINGERPRINT_SQL).first())) return false;
  }
  await writeSites(env);
  return true;
}

// The edge may turn our ETag into a weak one when it compresses the body.
const opaque = (tag: string) => tag.trim().replace(/^W\//, '');
const matches = (header: string | null, etag: string) =>
  header !== null && header.split(',').some((t) => t.trim() === '*' || opaque(t) === opaque(etag));

// While there is no file, a request builds it only after taking this claim: one
// row of import_state, so one request in all data centres builds, and a build
// that fails (an R2 put) is not repeated on every read. The cron needs none.
const CLAIM_MS = 60 * 60 * 1000;
async function claimFirstBuild(env: Env, now: Date): Promise<boolean> {
  const r = await env.DB.prepare(
    `INSERT INTO import_state (key, value) VALUES ('sites_first_build', ?1)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE import_state.value < ?2`,
  ).bind(now.toISOString(), new Date(now.getTime() - CLAIM_MS).toISOString()).run();
  return r.meta.changes === 1;
}

// GET /api/v1/sites and /api/v1/missions. Every URL shares one cached copy (a query string does not
// get a new one). Only before the first cron run is there no file in R2: it is
// built here once, and stored; a request that finds it being built gets 503, and
// so does one for the missions: only the map's request builds.
export async function sitesResponse(
  request: Request, env: SitesEnv, ctx: ExecutionContext, headers: Record<string, string>, file: 'sites' | 'missions' = 'sites',
): Promise<Response> {
  const cache = typeof caches === 'undefined' ? undefined : caches.default;
  const key = new Request(memoUrl(new URL(request.url).origin, file));
  let res = await cache?.match(key).catch(() => undefined);
  if (!res) {
    const stored = await bucket(env).get(file === 'sites' ? SITES_KEY : MISSIONS_KEY);
    if (!stored && (file !== 'sites' || !(await claimFirstBuild(env, new Date())))) {
      return new Response(JSON.stringify({ error: 'not_ready' }), {
        status: 503, headers: { ...headers, 'cache-control': 'no-store', 'retry-after': '60' },
      });
    }
    const { body, etag } = stored ? { body: await stored.text(), etag: stored.httpEtag } : await writeSites(env, new Date(), true);
    res = new Response(body, { headers: { ...headers, 'cache-control': `public, max-age=${TTL}`, etag } });
    if (cache) ctx.waitUntil(cache.put(key, res.clone()).catch(() => {}));
  }
  const etag = res.headers.get('etag') ?? '';
  if (!matches(request.headers.get('if-none-match'), etag)) return res;
  return new Response(null, { status: 304, headers: { ...headers, 'cache-control': `public, max-age=${TTL}`, etag } });
}

export interface HomeStats {
  photos: number | null;
  sitesWithPhoto: number;
  totalSites: number;
}

function parseCount(raw: string | undefined): number | null {
  if (raw === undefined || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * Reads homepage photo & site-coverage stats from the R2 sites object's
 * customMetadata via HEAD (O(1), no JSON download/parse, 0 D1 reads).
 * Updated hourly by refreshSites (and cached 5 min in HOME_STATS_MEMO), so
 * figures may lag up to ~1 h + 5 min behind an approval by design.
 */
export async function readHomeStats(env: Pick<SitesEnv, 'PICTURES'>): Promise<HomeStats | null> {
  if (!env.PICTURES) return null;
  const head = await (env.PICTURES as R2Bucket).head(SITES_KEY);
  const meta = head?.customMetadata;
  if (!meta) return null;
  const sitesWithPhoto = parseCount(meta.sitesWithPhoto);
  const totalSites = parseCount(meta.totalSites);
  if (sitesWithPhoto === null || totalSites === null) return null;
  return {
    photos: parseCount(meta.photos),
    sitesWithPhoto,
    totalSites,
  };
}
