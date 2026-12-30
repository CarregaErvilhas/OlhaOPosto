// Row shapes shared by the API and the HTML pages. No Workers types here, so
// the page renderer can be tested under Node (test/pages.test.ts).

export interface StationRow {
  id: string;
  code: string | null;
  opc: string | null;
  operator: string | null;
  name: string | null;
  address: string | null;
  municipality: string | null;
  region: string | null;
  lat: number;
  lon: number;
  status: string;
  osm_ref: string | null;
  updated_at: string;
  // 'osm': a station only OpenStreetMap has (Docs/arquitetura.md, *Postos em construção*
  // and *Postos só no OSM*), with its MOBI.E codes, space separated. 'manual': added
  // by a person. 'lead': from a community map (*Postos por confirmar*).
  source: string;
  codes: string | null;
  // On an OSM row: 'construction' | 'operating' | 'unconfirmed' (a lead: always
  // this one). On a NAP row missing from the
  // NAP: 'operating' while OSM still maps it as in service, else null.
  lifecycle?: string | null;
  // 1 on a station that left its source and that OSM says was taken away.
  removed_on_osm?: number | null;
  // 'customers' on any station OSM maps as only for the customers of the place
  // (listed); 'yes' only on an OSM row in service.
  access?: string | null;
  // On one to confirm: what is written about it at its source, one note per
  // line, in Portuguese. Third-party text. Only from getStation.
  notes?: string | null;
  // Its location (src/locations.ts): the hub, else the station area. Only from getStation.
  location_id?: string | null;
  location_name?: string | null;
  // A station added by hand: when a moderator reviewed it (kept it). NULL while
  // it waits in the queue. Only from getStation.
  reviewed_at?: string | null;
  // The location's main photo, when it has one. Only from getStation.
  location_photo_id?: string | null;
  location_photo_credit?: string | null;
}

export interface PointRow {
  point_id: string;
  evse_id: string | null;
  evse_compact: string | null;
  connector: string | null;
  max_kw: number | null;
  dc: number;
  status: string;
}

export interface EvseMatch {
  station_id: string;
  name: string | null;
  opc: string | null;
  operator: string | null;
  point_id: string;
  evse_id: string;
  evse_compact: string;
  connector: string | null;
  max_kw: number | null;
  dc: number;
  status: string;
  updated_at: string;
  // The station's position, for the Panoramax viewer link.
  lat: number;
  lon: number;
  // Main photos of the socket and of its station (0/1 from SQLite).
  socket_photo: number;
  socket_credit: string | null;
  socket_pano: string | null;
  station_photo: number;
  station_credit: string | null;
  station_pano: string | null;
}

// Station ids seen in the NAP: letters, digits, dashes and underscores
// (EZC-AMD-00051, HGP-MCN-HOTEL-CASAL_SILVA-C01). Anything else cannot be a station.
export const STATION_ID = /^[A-Za-z0-9_-]{1,64}$/;

// A socket's NAP EVSE code, with or without the `*` (PT*EDP*E*LSB*90050*01 or
// PTEDPELSB9005001). A few operators use dashes (PT*VIA*EMOBI-CSC-00189-3).
const EVSE_CODE = /^[A-Z0-9-]{3,64}$/;

export function compactCode(raw: string): string | null {
  const code = raw.replace(/\*/g, '').toUpperCase();
  return EVSE_CODE.test(code) ? code : null;
}

// The statuses with a public page. A merged station is not one: its id
// answers with a redirect to the NAP station (station_aliases). Nor is a
// 'private' one (OSM's access=private): it is nowhere, until OSM opens it.
export const PUBLIC_STATUSES = ['active', 'missing_from_nap', 'missing_from_osm', 'missing_from_list'] as const;
export const PUBLIC_SQL = `(${PUBLIC_STATUSES.map((s) => `'${s}'`).join(', ')})`;
export const isPublic = (s: { status: string }) => (PUBLIC_STATUSES as readonly string[]).includes(s.status);
// Still a place to send someone to photograph: in its source, or gone from the
// NAP while OSM maps it as in service (lifecycle 'operating', set by the
// import). Any other one may not exist any more: with no main photo it is on
// neither the map nor the lists of stations without a photo. Its page stays.
export const standing = (s: { status: string; lifecycle?: string | null }) =>
  s.status === 'active' || (s.status === 'missing_from_nap' && s.lifecycle === 'operating');
export const STANDING_SQL = `(s.status = 'active' OR (s.status = 'missing_from_nap' AND s.lifecycle = 'operating'))`;
// Only for the customers of the place (a hotel, a shop): nobody is sent there, so
// it is on no map, list or search, nor in the sitemap. Its page, photos and
// static links stay for who has the link (Postos PT shows these stations).
export const listed = (s: { access?: string | null }) => s.access !== 'customers';
export const LISTED_SQL = `s.access IS NOT 'customers'`;
// A location `l` with nothing to list: it has stations, all private or only
// for customers. One with no station at all stays, as before.
export const LOCATION_LISTED_SQL = `(NOT EXISTS (SELECT 1 FROM stations s WHERE s.location_id = l.id OR s.area_id = l.id)
        OR EXISTS (SELECT 1 FROM stations s WHERE (s.location_id = l.id OR s.area_id = l.id) AND s.status IN ${PUBLIC_SQL} AND ${LISTED_SQL}))`;
// Where a station's data comes from. Only for what says it (the source line,
// the API's fields) and for who updates the row (the import, the merges):
// never to decide what people can see or do on a station.
export const fromManual = (s: { source?: string | null }) => s.source === 'manual';
export const fromLead = (s: { source?: string | null }) => s.source === 'lead';
// Added by hand and still in the moderators' queue (reviewed_at).
export const manualPending = (s: { source?: string | null; status?: string; reviewed_at?: string | null }) =>
  s.source === 'manual' && s.status === 'active' && !s.reviewed_at;
// One of those being built (rows from before lifecycle existed are too).
export const underConstruction = (s: { source?: string | null; lifecycle?: string | null }) =>
  s.source === 'osm' && (s.lifecycle ?? 'construction') === 'construction';
// A place that may have a charger, to check on site: never one to charge at.
export const unconfirmed = (s: { lifecycle?: string | null }) => s.lifecycle === 'unconfirmed';
// The community map the leads come from, credited wherever they show.
export const LEADS = {
  name: 'Caça aos Postos de Carregamento',
  author: 'Alexandre Moleiro',
  url: 'https://umap.openstreetmap.fr/pt-pt/map/caca-aos-postos-de-carregamento_1386222',
} as const;
// One of those in service, that the NAP does not publish.
export const osmInService = (s: { source?: string | null; lifecycle?: string | null }) =>
  s.source === 'osm' && s.lifecycle === 'operating';
// A NAP station gone from the NAP that OSM still maps as in service.
export const goneButInService = (s: { source?: string | null; status?: string; lifecycle?: string | null }) =>
  s.source === 'nap' && s.status === 'missing_from_nap' && s.lifecycle === 'operating';

// Gone from its source, and OSM says it was taken away from the place.
export const removedOnOsm = (s: { status?: string; removed_on_osm?: number | null }) =>
  s.status !== 'active' && s.removed_on_osm === 1;

// Beyond this, a photo is considered far from its station (Docs/plan.md).
export const FAR_M = 300;

export interface SearchRow {
  id: string;
  name: string | null;
  opc: string | null;
  operator: string | null;
  address: string | null;
  municipality: string | null;
  region: string | null;
  lat: number;
  lon: number;
  status: string;
  source: string;
  lifecycle?: string | null;
  removed_on_osm?: number | null;
  reviewed_at?: string | null;
}

// What a person typed, as an FTS5 query: every word must match, each as a
// prefix ("amad" finds Amadora). The input is split on anything that is not a
// letter or digit, so quotes, `*`, `:` and FTS operators (NEAR, OR) never reach
// MATCH as syntax; each word goes in double quotes. One-letter words are
// dropped (they would match half the table), and the query is capped.
// "Portugal" is dropped too when other words remain: people type "Beja,
// Portugal" out of habit, every station is in Portugal, and as an AND term it
// only matched operators with Portugal in their name (issue #141). "pt" stays:
// it starts station and socket codes.
export const MAX_QUERY = 100;
export const API_MAX_RESULTS = 50;
const MAX_TERMS = 6;
const COUNTRY = new Set(['portugal']);

export type OsmType = 'node' | 'way' | 'relation';
export interface OsmRef {
  type: OsmType | null;
  digits: string | null;
  ambiguous: boolean;
  shortOnly?: boolean;
}

const OSM_TYPE_MAP: Record<string, OsmType> = {
  n: 'node', node: 'node',
  w: 'way', way: 'way',
  r: 'relation', rel: 'relation', relation: 'relation',
};
const OSM_SHORT_MAP: Record<OsmType, 'n' | 'w' | 'r'> = {
  node: 'n', way: 'w', relation: 'r',
};

// Recognizes OpenStreetMap element references, prefixes, and URLs so users
// can search by e.g. OSM-w1589934811, way/1589934811, w1589934811, osm:123,
// or https://www.openstreetmap.org/way/1589934811.
export function parseOsmRef(raw: string): OsmRef | null {
  const s = raw.normalize('NFC').slice(0, MAX_QUERY).trim();
  if (!s) return null;

  const url = /^(?:https?:\/\/)?(?:www\.)?(?:openstreetmap|osm)\.org\/(node|way|relation)\/(\d+)(?:[/?#].*)?$/i.exec(s);
  if (url) return { type: OSM_TYPE_MAP[url[1].toLowerCase()], digits: url[2], ambiguous: false };

  const osmTyped = /^osm[-:/\s]+(node|way|relation|rel|[nwr])[-:/\s]?(\d+)$/i.exec(s);
  if (osmTyped) return { type: OSM_TYPE_MAP[osmTyped[1].toLowerCase()], digits: osmTyped[2], ambiguous: false };

  const osmDigits = /^osm[-:/\s]+(\d+)$/i.exec(s);
  if (osmDigits) return { type: null, digits: osmDigits[1], ambiguous: false };

  const osmTypeOnly = /^osm[-:/\s]+(node|way|relation|rel|[nwr])\/?$/i.exec(s);
  if (osmTypeOnly) {
    const rawType = osmTypeOnly[1].toLowerCase();
    return { type: OSM_TYPE_MAP[rawType], digits: null, ambiguous: false, shortOnly: rawType.length === 1 && s.includes('-') };
  }

  const fullTyped = /^(node|way|relation|rel)[-:/\s]?(\d+)$/i.exec(s);
  if (fullTyped) return { type: OSM_TYPE_MAP[fullTyped[1].toLowerCase()], digits: fullTyped[2], ambiguous: false };

  const shortSep = /^([nwr])[:/](\d+)$/i.exec(s);
  if (shortSep) return { type: OSM_TYPE_MAP[shortSep[1].toLowerCase()], digits: shortSep[2], ambiguous: false };

  const shortDirect = /^([nwr])(\d+)$/i.exec(s);
  if (shortDirect) return { type: OSM_TYPE_MAP[shortDirect[1].toLowerCase()], digits: shortDirect[2], ambiguous: true };

  return null;
}

// Canonical OSM station id (OSM-w123 or OSM-n123) when `raw` names a node or
// way with digits; null otherwise.
export function osmStationId(raw: string): string | null {
  const ref = parseOsmRef(raw);
  if (!ref?.type || !ref.digits || ref.type === 'relation') return null;
  return `OSM-${OSM_SHORT_MAP[ref.type]}${ref.digits}`;
}

export function ftsQuery(raw: string): string | null {
  const osm = parseOsmRef(raw);
  if (osm) {
    if (osm.type && osm.digits) {
      const short = OSM_SHORT_MAP[osm.type];
      if (!osm.ambiguous) {
        return `({osm_ref osm_stalls} : "${osm.type} ${osm.digits}"* OR ("OSM" AND "${short}${osm.digits}"*))`;
      }
      // Ambiguous short-letter+digits (e.g. w1589934811 or road N125): keep
      // the plain token so road names still match, and only prefix-match OSM
      // ids when at least 4 digits are given so N125 does not match node/125*.
      const osmTerm = osm.digits.length >= 4
        ? `{osm_ref osm_stalls} : "${osm.type} ${osm.digits}"*`
        : `{osm_ref osm_stalls} : "${osm.type} ${osm.digits}"`;
      return `("${short}${osm.digits}"* OR ${osmTerm})`;
    }
    if (osm.digits) return `{osm_ref osm_stalls} : "${osm.digits}"*`;
    if (osm.type) {
      return osm.shortOnly
        ? `{id} : ("OSM" AND "${OSM_SHORT_MAP[osm.type]}"*)`
        : `{osm_ref osm_stalls} : "${osm.type}"`;
    }
  }
  return wordsQuery(raw);
}

// The plain-words part of ftsQuery: every word (two letters or digits at
// least) as a quoted prefix, never FTS syntax and never a column filter, so it
// fits any FTS5 table.
export function wordsQuery(raw: string): string | null {
  const words = raw.normalize('NFC').slice(0, MAX_QUERY).split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length >= 2);
  const places = words.filter((t) => !COUNTRY.has(t.toLowerCase()));
  const terms = (places.length ? places : words).slice(0, MAX_TERMS);
  return terms.length ? terms.map((t) => `"${t}"*`).join(' AND ') : null;
}

// How to look for locations (locations_fts, migration 0037): an OSM element
// written in full (way/123, w123, a link) is a location id lookup, since a
// location id is its element with the level's prefix; anything else, the plain
// words. ftsQuery's OSM column filters name stations_fts columns and must
// never reach locations_fts.
export function locationQuery(raw: string): { ids: string[] } | { match: string } | null {
  const osm = parseOsmRef(raw);
  if (osm?.type && osm.digits) {
    // w123 or r125 alone may be a word too (a road, a name): the whole token,
    // without the prefix star, matches the id's own token (HUB-w123 is "hub"
    // and "w123") and the same word in a name, in one index read.
    if (osm.ambiguous) return osm.type === 'node' ? wordMatch(raw) : { match: `"${OSM_SHORT_MAP[osm.type]}${osm.digits}"` };
    if (osm.type === 'way') return { ids: [`HUB-w${osm.digits}`, `EST-w${osm.digits}`] };
    if (osm.type === 'relation') return { ids: [`HUB-r${osm.digits}`] };
    return null;
  }
  if (osm) return null;
  return wordMatch(raw);
}
const wordMatch = (raw: string) => { const m = wordsQuery(raw); return m ? { match: m } : null; };

// Nearby search (GET /api/v1/stations?lat=&lon=&radius=). Strict parsing:
// Number('') is 0, and a blank lat must not search the Gulf of Guinea.
export const NEAR_DEFAULT_M = 500;
export const NEAR_MAX_M = 5000;
const DEGREES = /^-?\d{1,3}(\.\d{1,10})?$/;
const METRES = /^\d{1,5}$/;

export interface NearQuery {
  lat: number;
  lon: number;
  radius: number;
}

// null: no coordinates asked for; 'bad': asked, but not usable.
export function parseNear(params: URLSearchParams): NearQuery | 'bad' | null {
  const rawLat = params.get('lat');
  const rawLon = params.get('lon');
  const rawRadius = params.get('radius');
  if (rawLat === null && rawLon === null && rawRadius === null) return null;
  if (rawLat === null || rawLon === null || !DEGREES.test(rawLat) || !DEGREES.test(rawLon)) return 'bad';
  const lat = Number(rawLat);
  const lon = Number(rawLon);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return 'bad';
  if (rawRadius !== null && !METRES.test(rawRadius)) return 'bad';
  const radius = rawRadius === null ? NEAR_DEFAULT_M : Number(rawRadius);
  if (radius < 1 || radius > NEAR_MAX_M) return 'bad';
  return { lat, lon, radius };
}

// Filters of the station search (GET /api/v1/stations?opc=&has_photo=&municipality=)
// and of the list of stations without a photo. hasPhoto is about the station's
// own static link (its main photo), not about its sockets.
export interface StationFilters {
  opc?: string;
  // The operator's name, for the stations that have no operator id.
  operator?: string;
  // With `operator`: only the stations with no operator id (the «sem código»
  // choice of /postos/sem-foto). The API's own name filter takes both.
  noOpc?: true;
  municipality?: string;
  hasPhoto?: boolean;
}
const OPC = /^[A-Za-z0-9_-]{1,40}$/;
export const MAX_MUNICIPALITY = 80;
export const MAX_OPERATOR = 120;

// 'bad': a filter was given but not usable. An empty value counts as absent.
export function parseFilters(params: URLSearchParams): StationFilters | 'bad' {
  const f: StationFilters = {};
  const opc = params.get('opc')?.trim();
  if (opc) {
    if (!OPC.test(opc)) return 'bad';
    f.opc = opc;
  }
  const operator = params.get('operator')?.trim();
  if (operator) {
    if (operator.length > MAX_OPERATOR) return 'bad';
    f.operator = operator;
  }
  const municipality = params.get('municipality')?.trim();
  if (municipality) {
    if (municipality.length > MAX_MUNICIPALITY) return 'bad';
    f.municipality = municipality;
  }
  const has = params.get('has_photo')?.trim().toLowerCase();
  if (has) {
    if (has === 'true' || has === '1') f.hasPhoto = true;
    else if (has === 'false' || has === '0') f.hasPhoto = false;
    else return 'bad';
  }
  return f;
}

export const hasFilters = (f: StationFilters) => f.opc !== undefined || f.operator !== undefined || f.municipality !== undefined || f.hasPhoto !== undefined;

const EARTH_M = 6_371_008.8; // mean radius
const rad = (d: number) => (d * Math.PI) / 180;

// Haversine: metres between two points, plenty for a few kilometres.
export function distanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

// A box that contains the circle, with 1% to spare; the exact cut is distanceM.
export function boundingBox(q: NearQuery): { minLat: number; maxLat: number; minLon: number; maxLon: number } {
  const dLat = ((q.radius * 1.01) / EARTH_M) * (180 / Math.PI);
  const cos = Math.cos(rad(q.lat));
  const dLon = cos < 1e-6 ? 180 : Math.min(180, dLat / cos);
  return { minLat: q.lat - dLat, maxLat: q.lat + dLat, minLon: q.lon - dLon, maxLon: q.lon + dLon };
}


// Published main photos of a station and its sockets, by target (station id
// or compact EVSE code).
export type MainPhotos = Record<string, { credit: string | null; panoramax_id?: string | null; photo_id?: string }>;

// One of our published photos of a station under construction: it has no
// main photo (no static link until the merge), so they show as a gallery,
// with Panoramax's own thumbnail and the credit page.
export type OwnPhoto = {
  id: string;
  credit: string | null;
  panoramax_id: string;
  // The socket it shows, or null for the station in general.
  evse_compact?: string | null;
  // `plate`: a charger's rating plate, shown in its own gallery.
  kind?: 'photo' | 'plate';
};

// A station on the home page, with its newest published photos of ours (newest
// first, rating plates left out). One row per photo comes from the query.
export type RecentStation = {
  id: string;
  name: string | null;
  municipality: string | null;
  source: string;
  status: string;
  lifecycle?: string | null;
  photos: { id: string; credit: string | null; panoramax_id: string }[];
};

// One published main photo, for apps that copy them (postos.ocarroeletrico.com).
export type MainPhotoRow = {
  target: string;
  station_id: string;
  code: string | null;
  credit: string | null;
  panoramax_id: string | null;
  photo_id: string;
  published_at: string;
};

// The name as stored: NFC, every run of whitespace one space, no control
// or format characters (zero-width spaces, direction marks), trimmed.
export function normalizeName(raw: string): string {
  return raw.normalize('NFC')
    .replace(/[\t\n\v\f\r\p{Z}]+/gu, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/ {2,}/g, ' ')
    .trim();
}

// A name folded for comparison: without accents, case, spaces or
// punctuation, so «João_Silva» and «joao silva» are the same name. Used to
// stop a pseudonym from reading like someone else's name (src/credit.ts).
export function nameKey(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}
