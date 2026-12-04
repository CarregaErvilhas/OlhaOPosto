// The sites of the home page map (GET /api/v1/sites, Docs/arquitetura.md,
// *API e site*): one point per location (the top level a station sits in,
// stations.location_id) and one per public station in no location.
//
// Never built per request: D1 Free stops every query once a day reads 5
// million rows (Docs/cloudflare.md, section 4), and a build reads the whole
// stations table. The hourly cron writes the JSON to R2 and the route serves
// that copy, kept a few minutes in this data centre's Cache API.
import { hasMainOf, type Env } from './data.ts';
import { memoUrl } from './memo.ts';
import { PUBLIC_SQL } from './types.ts';

// The cron of wrangler.json that builds the file; any other runs the tasks of
// scheduled() (src/index.ts).
export const SITES_CRON = '17 * * * *';
// In the `pictures` bucket, which pictures.ocarroeletrico.com serves whole. A
// static photo link is <target>.jpg and a target has no slash (STATION_ID), so
// this key can never be one.
export const SITES_KEY = '_internal/map/sites.json';
const TTL = 300;

export type Site = [id: string, lat: number, lon: number, stations: number, photo: 0 | 1, name: string | null];

export type SitesEnv = Env & { PICTURES?: unknown };

// Public stations as in the search, without those under construction
// (underConstruction, src/types.ts): nobody charges there yet. And every active
// location, areas included. Two scans grouped here: joining and grouping in SQL
// read about twice the rows.
const STATIONS_SQL = `
SELECT s.id, s.name, s.lat, s.lon, s.location_id, ${hasMainOf('s.id')} AS photo
  FROM stations s
 WHERE s.status IN ${PUBLIC_SQL} AND (s.source <> 'osm' OR s.lifecycle = 'operating')`;
const LOCATIONS_SQL = `
SELECT l.id, l.hub_id, l.name, l.lat, l.lon, ${hasMainOf('l.id')} AS photo
  FROM locations l
 WHERE l.status = 'active'`;

interface Row { id: string; name: string | null; lat: number; lon: number; photo: number }
type StationSiteRow = Row & { location_id: string | null };
type LocationSiteRow = Row & { hub_id: string | null };

// About a metre.
const round5 = (x: number) => Math.round(x * 1e5) / 1e5;
const site = (r: Row, stations: number, photo: boolean): Site =>
  [r.id, round5(r.lat), round5(r.lon), stations, photo ? 1 : 0, r.name || null];

// One site per active location that is some station's location_id, and one per
// station in none (or whose location is not active, so it never drops off the
// map). photo: one of the site's stations, the location or one of its station
// areas has a main photo. An unnamed location takes the first of its stations'
// names.
export async function buildSites(env: Env, now = new Date()): Promise<string> {
  const [stations, locations] = await env.DB.batch([env.DB.prepare(STATIONS_SQL), env.DB.prepare(LOCATIONS_SQL)]);
  const active = new Map<string, LocationSiteRow>();
  const areaPhoto = new Set<string>();
  for (const l of locations.results as LocationSiteRow[]) {
    active.set(l.id, l);
    if (l.hub_id && l.photo) areaPhoto.add(l.hub_id);
  }
  const sites = new Map<string, Site>();
  const stationNames = new Map<string, string>();
  for (const s of stations.results as StationSiteRow[]) {
    const l = s.location_id ? active.get(s.location_id) : undefined;
    if (!l) {
      sites.set(s.id, site(s, 1, !!s.photo));
      continue;
    }
    let at = sites.get(l.id);
    if (!at) sites.set(l.id, (at = site(l, 0, !!l.photo || areaPhoto.has(l.id))));
    at[3]++;
    if (s.photo) at[4] = 1;
    const first = stationNames.get(l.id);
    if (s.name && (!first || s.name < first)) stationNames.set(l.id, s.name);
  }
  for (const [id, name] of stationNames) sites.get(id)![5] ??= name;
  const sorted = [...sites.values()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return JSON.stringify({ generatedAt: now.toISOString(), sites: sorted });
}

const bucket = (env: SitesEnv) => env.PICTURES as R2Bucket;

// Builds the file and keeps it in R2.
export async function writeSites(env: SitesEnv, now = new Date()): Promise<{ body: string; etag: string }> {
  const body = await buildSites(env, now);
  const stored = await bucket(env).put(SITES_KEY, body, {
    httpMetadata: { contentType: 'application/json; charset=utf-8', cacheControl: `public, max-age=${TTL}` },
  });
  return { body, etag: stored.httpEtag };
}

// The edge may turn our ETag into a weak one when it compresses the body.
const opaque = (tag: string) => tag.trim().replace(/^W\//, '');
const matches = (header: string | null, etag: string) =>
  header !== null && header.split(',').some((t) => t.trim() === '*' || opaque(t) === opaque(etag));

// GET /api/v1/sites. Every URL shares one cached copy (a query string does not
// get a new one). Only before the first cron run is there no file in R2: it is
// built here once, and stored.
export async function sitesResponse(
  request: Request, env: SitesEnv, ctx: ExecutionContext, headers: Record<string, string>,
): Promise<Response> {
  const cache = typeof caches === 'undefined' ? undefined : caches.default;
  const key = new Request(memoUrl(new URL(request.url).origin, 'sites'));
  let res = await cache?.match(key).catch(() => undefined);
  if (!res) {
    const stored = await bucket(env).get(SITES_KEY);
    const { body, etag } = stored ? { body: await stored.text(), etag: stored.httpEtag } : await writeSites(env);
    res = new Response(body, { headers: { ...headers, 'cache-control': `public, max-age=${TTL}`, etag } });
    if (cache) ctx.waitUntil(cache.put(key, res.clone()).catch(() => {}));
  }
  const etag = res.headers.get('etag') ?? '';
  if (!matches(request.headers.get('if-none-match'), etag)) return res;
  return new Response(null, { status: 304, headers: { ...headers, 'cache-control': `public, max-age=${TTL}`, etag } });
}
