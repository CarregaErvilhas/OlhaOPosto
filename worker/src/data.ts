// The one data path for stations and sockets: the JSON API and the HTML pages
// both read through here, so visibility rules live in one place.
import { notLocationTarget } from './categories.ts';
import {
  boundingBox, compactCode, distanceM, ftsQuery, isPublic, LISTED_SQL, LOCATION_LISTED_SQL, PUBLIC_SQL, STANDING_SQL, STATION_ID,
  type EvseMatch, type NearQuery, type PointRow, type SearchRow, type StationFilters, type StationRow,
  type MainPhotoRow, type MainPhotos, type OwnPhoto, type RecentStation,
} from './types.ts';

// The most of our own photos shown for a station under construction.
const OWN_LIMIT = 24;
// The home page: how many stations, and thumbnails for each.
const RECENT_STATIONS = 3;
const RECENT_PHOTOS = 4;

export interface Env {
  DB: D1Database;
}

// Cloudflare D1 free-tier quota errors carry messages like
// "D1_ERROR: ... exceeded ... limit" or mention quota/daily read/write limits.
export const isD1QuotaError = (err: unknown): boolean => {
  const msg = err instanceof Error ? err.message : String(err);
  return /quota|exceeded|daily.*limit|row.*limit|too many.*read|read.*limit|write.*limit/i.test(msg);
};

export const isD1Error = (err: unknown): boolean => {
  const msg = err instanceof Error ? err.message : String(err);
  if (/fts5|syntax error/i.test(msg)) return false;
  return isD1QuotaError(err) || /\bD1_[A-Z_]+\b|SQLITE_(?:BUSY|LOCKED|FULL|IOERR|CANTOPEN|NOMEM)|database.*(unavailable|busy|locked|overloaded)/i.test(msg);
};

export async function getStation(env: Env, id: string): Promise<{ station: StationRow; points: PointRow[]; mains: MainPhotos; own: OwnPhoto[] } | null> {
  if (!STATION_ID.test(id)) return null;
  // One round trip for both queries: the D1 primary is in the EU jurisdiction
  // (Eastern Europe), so every extra query is another trip from the edge.
  const [station, points, mains, own] = await env.DB.batch([
    env.DB.prepare(
      `SELECT s.id, s.code, s.opc, s.operator, s.name, s.address, s.municipality, s.region, s.lat, s.lon,
              s.status, s.osm_ref, s.updated_at, s.source, s.codes, s.lifecycle, s.removed_on_osm, s.access, s.questions, s.location_id,
              s.reviewed_at,
              (SELECT name FROM locations WHERE id = s.location_id) AS location_name,
              lp.id AS location_photo_id, lp.credit AS location_photo_credit
         FROM stations s
         -- The location's main photo (its static link): the page shows its
         -- thumbnail when the station has no photo of its own.
         LEFT JOIN selections lsel ON lsel.target = s.location_id AND lsel.published_at IS NOT NULL AND lsel.lost_at IS NULL
         LEFT JOIN photos lp ON lp.id = lsel.photo_id AND lp.status = 'published'
        WHERE s.id = ?`,
    ).bind(id),
    env.DB.prepare(
      `SELECT point_id, evse_id, evse_compact, connector, max_kw, dc, status
         FROM evses WHERE station_id = ? ORDER BY point_id`,
    ).bind(id),
    env.DB.prepare(
      `SELECT sel.target, p.credit, p.panoramax_id, p.id AS photo_id
         FROM selections sel JOIN photos p ON p.id = sel.photo_id
        WHERE sel.station_id = ? AND sel.published_at IS NOT NULL AND p.status = 'published'
          AND ${notLocationTarget('sel')}`,
    ).bind(id),
    // Our published photos that are not a main photo (a station under
    // construction has none, so all of its photos): the page shows them as a
    // gallery. Current mains are left out, the page already shows those.
    env.DB.prepare(
      `SELECT p.id, p.credit, p.panoramax_id, p.evse_compact, p.kind
         FROM photos p
        WHERE p.station_id = ? AND p.origin = 'olhaoposto' AND p.status = 'published' AND p.panoramax_id IS NOT NULL
          AND p.location_id IS NULL
          AND p.id NOT IN (SELECT sel.photo_id FROM selections sel
                            WHERE sel.station_id = ? AND sel.published_at IS NOT NULL AND sel.lost_at IS NULL)
        ORDER BY p.approved_at, p.id LIMIT ${OWN_LIMIT}`,
    ).bind(id, id),
  ]);
  const s = (station.results as StationRow[])[0];
  if (!s || !isPublic(s)) return null;
  const byTarget: MainPhotos = {};
  for (const m of mains.results as { target: string; credit: string | null; panoramax_id: string | null; photo_id: string }[]) {
    byTarget[m.target] = { credit: m.credit, panoramax_id: m.panoramax_id, photo_id: m.photo_id };
  }
  return { station: s, points: points.results as PointRow[], mains: byTarget, own: own.results as OwnPhoto[] };
}

// The public stations whose photos were published last, for the home page.
// Walks the `photos_recent` partial index newest-first in small batches until
// RECENT_STATIONS distinct public stations are found, then reads up to
// RECENT_PHOTOS latest photos for just those stations.
export async function recentPhotoStations(env: Env): Promise<RecentStation[]> {
  type BatchRow = {
    id: string; station_id: string; approved_at: string;
    name: string | null; municipality: string | null; source: string; status: string; lifecycle: string | null;
  };
  type PhotoItem = RecentStation['photos'][number];
  const BATCH = 60;
  const MAX_BATCHES = 10;
  const found = new Map<string, { last: string; name: string | null; municipality: string | null; source: string; status: string; lifecycle: string | null }>();
  let cursorAt: string | null = null;
  let cursorId: string | null = null;
  let cutoff: string | null = null;

  for (let step = 0; step < MAX_BATCHES; step++) {
    const cursorSql = cursorAt === null ? '' : ' AND (p.approved_at, p.id) < (?, ?)';
    // Stations already found are left out, so one busy station cannot use up
    // every batch before the older ones are reached.
    const seen = [...found.keys()];
    const seenSql = seen.length ? ' AND p.station_id NOT IN (SELECT value FROM json_each(?))' : '';
    const stmt = env.DB.prepare(
      `SELECT p.id, p.station_id, p.approved_at,
              s.name, s.municipality, s.source, s.status, s.lifecycle
         FROM photos p JOIN stations s ON s.id = p.station_id
        WHERE p.origin = 'olhaoposto' AND p.status = 'published' AND p.kind <> 'plate'
          AND p.panoramax_id IS NOT NULL AND p.approved_at IS NOT NULL
          AND s.status IN ${PUBLIC_SQL} AND ${LISTED_SQL}${cursorSql}${seenSql}
        ORDER BY p.approved_at DESC, p.id DESC
        LIMIT ${BATCH}`,
    );
    const args = [...(cursorAt === null ? [] : [cursorAt, cursorId]), ...(seen.length ? [JSON.stringify(seen)] : [])];
    const bound: D1PreparedStatement = args.length ? stmt.bind(...args) : stmt;
    const { results } = await bound.all<BatchRow>();
    for (const r of results) {
      if (cutoff !== null && r.approved_at < cutoff) break;
      if (!found.has(r.station_id)) {
        found.set(r.station_id, {
          last: r.approved_at, name: r.name, municipality: r.municipality,
          source: r.source, status: r.status, lifecycle: r.lifecycle,
        });
        if (found.size === RECENT_STATIONS) cutoff = r.approved_at;
      }
    }
    if (results.length < BATCH) break;
    const last = results[results.length - 1];
    if (cutoff !== null && last.approved_at < cutoff) break;
    cursorAt = last.approved_at;
    cursorId = last.id;
  }
  if (!found.size) return [];

  const chosen = [...found.entries()]
    .sort((a, b) => (a[1].last === b[1].last ? (a[0] < b[0] ? -1 : 1) : a[1].last > b[1].last ? -1 : 1))
    .slice(0, RECENT_STATIONS);
  const batches = await env.DB.batch(chosen.map(([stationId]) =>
    env.DB.prepare(
      `SELECT id, credit, panoramax_id
         FROM photos
        WHERE station_id = ? AND status = 'published' AND origin = 'olhaoposto'
          AND kind <> 'plate' AND panoramax_id IS NOT NULL
        ORDER BY approved_at DESC, id
        LIMIT ${RECENT_PHOTOS}`,
    ).bind(stationId)));
  return chosen.map(([id, meta], i) => ({
    id,
    name: meta.name,
    municipality: meta.municipality,
    source: meta.source,
    status: meta.status,
    lifecycle: meta.lifecycle,
    photos: (batches[i].results as PhotoItem[]),
  }));
}

// Every published main photo of a public station or socket, for sites that
// copy the thumbnails (the NAP dashboard reads this every 6 hours). The R2 keys are
// <target>.jpg, .thumb.jpg and .full.jpg on pictures.*.
export async function listMainPhotos(env: Env): Promise<MainPhotoRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT sel.target, sel.station_id, s.code, p.credit, p.panoramax_id, p.id AS photo_id, sel.published_at
       FROM selections sel
       JOIN photos p ON p.id = sel.photo_id
       JOIN stations s ON s.id = sel.station_id
      WHERE sel.published_at IS NOT NULL AND p.status = 'published'
        AND s.status IN ${PUBLIC_SQL} AND ${notLocationTarget('sel')}
      ORDER BY sel.target`,
  ).all<MainPhotoRow>();
  return results;
}

// Every public socket with this code. Usually one; the NAP does not promise it.
export async function findEvse(env: Env, raw: string): Promise<EvseMatch[]> {
  const code = compactCode(raw);
  if (!code) return [];
  const { results } = await env.DB.prepare(
    // The main photos of the socket and of its station ride along. The photo
    // status sits in the ON clause: in WHERE it would drop every socket
    // without a photo. A socket target is matched with its station too,
    // because the NAP can repeat a code across stations.
    `SELECT e.station_id, s.name, s.opc, s.operator, s.lat, s.lon, e.point_id, e.evse_id, e.evse_compact,
            e.connector, e.max_kw, e.dc, e.status, e.updated_at,
            ps.id IS NOT NULL AS socket_photo, ps.credit AS socket_credit, ps.panoramax_id AS socket_pano,
            pt.id IS NOT NULL AS station_photo, pt.credit AS station_credit, pt.panoramax_id AS station_pano
       FROM evses e JOIN stations s ON s.id = e.station_id
       LEFT JOIN selections ss ON ss.target = e.evse_compact AND ss.station_id = e.station_id AND ss.published_at IS NOT NULL
       LEFT JOIN photos ps ON ps.id = ss.photo_id AND ps.status = 'published'
       LEFT JOIN selections st ON st.target = e.station_id AND st.published_at IS NOT NULL
       LEFT JOIN photos pt ON pt.id = st.photo_id AND pt.status = 'published'
      WHERE e.evse_compact = ? AND s.status IN ${PUBLIC_SQL}
      ORDER BY e.station_id, e.point_id`,
  ).bind(code).all<EvseMatch>();
  return results;
}

// Every listed station with the last
// time its page could have changed: its own row, any of its sockets, a photo
// approved or a main photo published. Indexed lookups per station; cached a day.
export async function listStations(env: Env): Promise<{ id: string; lastmod: string }[]> {
  const { results } = await env.DB.prepare(
    `SELECT s.id,
            max(s.updated_at,
                coalesce((SELECT max(e.updated_at) FROM evses e WHERE e.station_id = s.id), ''),
                coalesce((SELECT max(p.approved_at) FROM photos p WHERE p.station_id = s.id AND p.status = 'published'), ''),
                coalesce((SELECT max(sel.published_at) FROM selections sel WHERE sel.station_id = s.id), '')) AS lastmod
       FROM stations s
      WHERE s.status IN ${PUBLIC_SQL} AND ${LISTED_SQL} AND s.lifecycle IS NOT 'unconfirmed'
      ORDER BY s.id`,
  ).all<{ id: string; lastmod: string }>();
  return results;
}

// Every location with a page a search engine should keep (a dissolved one is noindex).
export async function listActiveLocations(env: Env): Promise<{ id: string; lastmod: string }[]> {
  const { results } = await env.DB.prepare(
    `SELECT l.id, l.updated_at AS lastmod FROM locations l WHERE l.status = 'active' AND ${LOCATION_LISTED_SQL} ORDER BY l.id`,
  ).all<{ id: string; lastmod: string }>();
  return results;
}

// `target` (a column with a station or location id) has a published main
// photo: its static link answers 200.
export const hasMainOf = (target: string) => `EXISTS (SELECT 1 FROM selections sel JOIN photos ph ON ph.id = sel.photo_id
   WHERE sel.target = ${target} AND sel.published_at IS NOT NULL AND sel.lost_at IS NULL AND ph.status = 'published')`;
const HAS_MAIN = hasMainOf('s.id');

// The extra WHERE terms of a station query on `stations s`, with their binds
// in order. Always starts with AND, so it follows a status test.
export function filterSql(f: StationFilters): { sql: string; binds: string[] } {
  const parts: string[] = [];
  const binds: string[] = [];
  if (f.opc) { parts.push('s.opc = ? COLLATE NOCASE'); binds.push(f.opc); }
  if (f.operator) { parts.push('s.operator = ? COLLATE NOCASE'); binds.push(f.operator); }
  if (f.noOpc) parts.push('s.opc IS NULL');
  if (f.municipality) { parts.push('s.municipality = ? COLLATE NOCASE'); binds.push(f.municipality); }
  if (f.hasPhoto === true) parts.push(HAS_MAIN);
  // Without a photo means a static link that would answer 404, on a station
  // that is still there to photograph.
  if (f.hasPhoto === false) parts.push(`${STANDING_SQL} AND NOT ${HAS_MAIN}`);
  return { sql: parts.map((p) => ` AND ${p}`).join(''), binds };
}

// Every list and search below: public, and not only for customers.
const PUBLIC = `s.status IN ${PUBLIC_SQL} AND ${LISTED_SQL}`;
const SEARCH_COLUMNS = 's.id, s.name, s.opc, s.operator, s.address, s.municipality, s.region, s.lat, s.lon, s.status, s.source, s.lifecycle, s.removed_on_osm, s.reviewed_at';

// Public stations whose code, name, address, town or operator match every
// word typed, best match first (FTS5 bm25). Reads the index entries that match
// plus one stations row per result, not the whole table.
export async function searchStations(env: Env, raw: string, limit: number, filters: StationFilters = {}): Promise<SearchRow[]> {
  const match = ftsQuery(raw);
  if (!match) return [];
  const f = filterSql(filters);
  try {
    const { results } = await env.DB.prepare(
      `SELECT ${SEARCH_COLUMNS}
         FROM stations_fts f JOIN stations s ON s.rowid = f.rowid
        WHERE stations_fts MATCH ? AND ${PUBLIC}${f.sql}
        ORDER BY f.rank
        LIMIT ?`,
    ).bind(match, ...f.binds, limit).all<SearchRow>();
    return results;
  } catch (err) {
    // Re-throw D1 quota/outage errors so the Worker returns 503 and the home
    // map switches to client-side light-mode search instead of showing 0 hits.
    if (isD1Error(err)) throw err;
    // ftsQuery leaves no syntax for MATCH to choke on, but a syntax quirk must
    // never turn into a 500: no results is the honest answer.
    return [];
  }
}

export type NearRow = SearchRow & { distance_m: number };

// Public stations within q.radius metres, nearest first. The box comes from
// the stations_lat_lon index; the circle and the order are done here.
export async function nearStations(env: Env, q: NearQuery, limit: number, filters: StationFilters = {}): Promise<NearRow[]> {
  const b = boundingBox(q);
  const f = filterSql(filters);
  const { results } = await env.DB.prepare(
    `SELECT ${SEARCH_COLUMNS}
       FROM stations s
      WHERE s.lat BETWEEN ? AND ? AND s.lon BETWEEN ? AND ? AND ${PUBLIC}${f.sql}`,
  ).bind(b.minLat, b.maxLat, b.minLon, b.maxLon, ...f.binds).all<SearchRow>();
  return results
    .map((r) => ({ ...r, distance_m: Math.round(distanceM(q.lat, q.lon, r.lat, r.lon)) }))
    .filter((r) => r.distance_m <= q.radius)
    .sort((a, b) => a.distance_m - b.distance_m || a.id.localeCompare(b.id))
    .slice(0, limit);
}

// Public stations that match the filters alone, by id, a page after the id
// `after` (keyset paging). Asks for one more than `limit`: the caller sees
// from it whether there is a next page.
export async function filterStations(env: Env, filters: StationFilters, limit: number, after = ''): Promise<{ rows: SearchRow[]; next: string | null }> {
  const f = filterSql(filters);
  const { results } = await env.DB.prepare(
    `SELECT ${SEARCH_COLUMNS} FROM stations s WHERE ${PUBLIC} AND s.id > ?${f.sql} ORDER BY s.id LIMIT ?`,
  ).bind(after, ...f.binds, limit + 1).all<SearchRow>();
  const rows = results.slice(0, limit);
  return { rows, next: results.length > limit ? rows[rows.length - 1].id : null };
}

// `name`: the value is the operator's name, for stations with no operator id.
export interface Facet { value: string; label: string; n: number; name?: true }
export interface NoPhotoFacets { total: number; municipalities: Facet[]; operators: Facet[] }

// ASCII case only, as the filter's COLLATE NOCASE compares.
export const noCase = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

export function buildNoPhotoFacets(
  rows: { municipality: string | null; opc: string | null; operator: string | null; n?: number }[],
): NoPhotoFacets {
  const town = new Map<string, number>();
  const op = new Map<string, Facet>();
  let total = 0;
  for (const r of rows) {
    const n = r.n ?? 1;
    total += n;
    if (r.municipality) town.set(r.municipality, (town.get(r.municipality) ?? 0) + n);
    if (r.opc) {
      const prev = op.get(r.opc);
      op.set(r.opc, { value: r.opc, label: r.operator ?? r.opc, n: (prev?.n ?? 0) + n });
    } else if (r.operator) {
      const key = `name:${noCase(r.operator)}`;
      const prev = op.get(key);
      op.set(key, { value: prev?.value ?? r.operator, label: prev?.label ?? r.operator, n: (prev?.n ?? 0) + n, name: true });
    }
  }
  const byLabel = (a: Facet, b: Facet) => a.label.localeCompare(b.label, 'pt');
  return {
    total,
    municipalities: [...town].map(([value, n]) => ({ value, label: value, n })).sort(byLabel),
    operators: [...op.values()].sort(byLabel),
  };
}

// Stations without a main photo, counted by town and by operator, for the
// filters of the "sem foto" page. Fallback when the R2 copy built by the
// hourly sites cron is absent (tests, or before the first cron run).
export async function withoutPhotoFacets(env: Env): Promise<NoPhotoFacets> {
  const { results } = await env.DB.prepare(
    `SELECT s.municipality, s.opc, s.operator, COUNT(*) AS n
       FROM stations s WHERE ${STANDING_SQL} AND ${LISTED_SQL} AND NOT ${HAS_MAIN}
      GROUP BY s.municipality, s.opc, s.operator`,
  ).all<{ municipality: string | null; opc: string | null; operator: string | null; n: number }>();
  return buildNoPhotoFacets(results);
}

export interface MissingSocket {
  station_id: string;
  name: string | null;
  municipality: string | null;
  operator: string | null;
  evse_id: string;
  evse_compact: string;
  connector: string | null;
  max_kw: number | null;
}

// Sockets with a NAP EVSE code (they have a static link) and no main photo
// yet, on active stations, for the MCP campaigns (src/mcp.ts). Keyset paging
// on PRIMARY KEY (station_id, point_id) via row-value comparison so deep pages
// seek directly instead of scanning `evses`.
export async function socketsWithoutPhoto(
  env: Env, filters: StationFilters, limit: number, after = '',
): Promise<{ rows: MissingSocket[]; next: string | null }> {
  const f = filterSql({ ...filters, hasPhoto: undefined });
  const sep = after.indexOf('|');
  const [afterStation, afterPoint] = after ? (sep >= 0 ? [after.slice(0, sep), after.slice(sep + 1)] : [after, '']) : ['', ''];
  const { results } = await env.DB.prepare(
    `SELECT e.station_id, s.name, s.municipality, s.operator, e.evse_id, e.evse_compact, e.connector, e.max_kw,
            e.station_id || '|' || e.point_id AS cursor
       FROM evses e JOIN stations s ON s.id = e.station_id
      WHERE s.status = 'active' AND ${LISTED_SQL} AND e.evse_compact IS NOT NULL AND e.status = 'active'
        AND s.id >= ? AND (e.station_id, e.point_id) > (?, ?)${f.sql}
        AND NOT EXISTS (SELECT 1 FROM selections sel JOIN photos ph ON ph.id = sel.photo_id
          WHERE sel.target = e.evse_compact AND +sel.station_id = e.station_id
            AND sel.published_at IS NOT NULL AND ph.status = 'published')
      ORDER BY e.station_id, e.point_id
      LIMIT ?`,
  ).bind(afterStation, afterStation, afterPoint, ...f.binds, limit + 1).all<MissingSocket & { cursor: string }>();
  const page = results.slice(0, limit);
  return {
    rows: page.map(({ cursor: _c, ...r }) => r),
    next: results.length > limit ? page[page.length - 1].cursor : null,
  };
}
