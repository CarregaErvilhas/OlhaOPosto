// The pure parts of the home page map (public/homemap.js): what a site of
// GET /api/v1/sites is, what each mode paints, and what the side panel says of
// a station or a location. Apart, so the tests read them without a browser.

import { parseCoords } from './coords.js';

/** @typedef {[id: string, lat: number, lon: number, stations: number, photo: 0 | 1, name: string | null, state?: 'unconfirmed' | null, asks?: string[]]} Site */

/** The country with its islands: the map does not leave it. */
export const LIMITS = [[-34, 28], [-3.5, 44.5]];
/**
 * A PMTiles protocol whose missing tiles are errors. The reader answers them
 * with no bytes, which MapLibre draws as an empty tile (the grey background);
 * on a 404 a sparse source looks for a wider tile instead.
 * @param {(request: any, abort: AbortController) => Promise<any>} read
 * @param {(url: string) => Error} missing MapLibre's own 404: only its class keeps the status on the way to the worker.
 */
export const knownTiles = (read, missing) => async (/** @type {any} */ request, /** @type {AbortController} */ abort) => {
  const answer = await read(request, abort);
  if (request.type !== 'json' && !answer.data?.byteLength) throw missing(request.url);
  return answer;
};
/** The zoom of one place: coordinates typed, one result, a station opened. */
export const NEAR_ZOOM = 15;
/** The most results the home search asks for, and lists beside the map. */
export const LISTED = 20;

/** From this zoom the points take their full shapes; below it, small dots. */
export const FULL_Z = 10.5;
/** The side of the square image of a location, and the empty border around it
 * that holds its distance field. The field ends 6 px outside the shape, and a
 * border is drawn in it at the image's own scale: a larger image leaves less
 * room for one, and the widest (high contrast) would fill the whole square. */
export const SQUARE = 32;
export const SQUARE_BUFFER = 8;
export const FILTERS = ['all', 'photo', 'missing', 'asks'];

/** A site is a location (hub or station area) or a station on its own. */
export const isLocationSite = (/** @type {string} */ id) => /^(HUB|EST)-[wr]\d+$/.test(id);

/** The remembered filter; «Tudo» when there is none. */
export const readFilter = (/** @type {string | null} */ v) => (v && FILTERS.includes(v) ? v : 'all');

/** The remembered high contrast; the system's preference until a choice. */
export const readContrast = (/** @type {string | null} */ v, /** @type {boolean} */ prefersMore) =>
  (v === '1' ? true : v === '0' ? false : prefersMore);

/**
 * The sites of GET /api/v1/sites. 503 only right after a first deploy, while
 * the file is being built: waits as the answer says, twice. Null when it is
 * still not there, or when `live` says the load that asked was given up.
 * @param {{ get: () => Promise<{ ok: boolean, status: number, headers: { get: (name: string) => string | null }, json: () => Promise<any> }>,
 *   wait: (ms: number) => Promise<unknown>, live: () => boolean, preparing: () => void }} load
 * @returns {Promise<Site[] | null>}
 */
export async function readSites({ get, wait, live, preparing }) {
  for (let tries = 0; ; tries++) {
    const res = await get();
    if (res.ok) return (await res.json()).sites;
    if (res.status !== 503) throw new Error('sites ' + res.status);
    if (tries === 2 || !live()) return null;
    preparing();
    await wait(1000 * Math.min(Number(res.headers.get('retry-after')) || 60, 120));
    if (!live()) return null;
  }
}

/**
 * Settles as `ready` does, or rejects after `ms` of the page in view without a
 * break. A hidden page may not draw: no time runs then, and coming back into
 * view starts the interval again.
 * @param {Promise<unknown>} ready
 * @param {number} ms
 * @param {{ hidden: boolean, addEventListener: (type: string, run: () => void) => void,
 *   removeEventListener: (type: string, run: () => void) => void }} page
 */
export function withinView(ready, ms, page) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  let arm = () => {};
  const late = new Promise((_, fail) => {
    arm = () => {
      clearTimeout(timer);
      if (!page.hidden) timer = setTimeout(() => fail(new Error('too slow')), ms);
    };
  });
  arm();
  page.addEventListener('visibilitychange', arm);
  return Promise.race([ready, late]).finally(() => {
    clearTimeout(timer);
    page.removeEventListener('visibilitychange', arm);
  });
}

export const siteFeatures = (/** @type {Site[]} */ sites) => ({
  type: 'FeatureCollection',
  features: sites.map(([id, lat, lon, n, ph, , , asks]) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: { id, n, ph, loc: isLocationSite(id) ? 1 : 0, q: asks?.length ? 1 : 0 },
  })),
});

/**
 * The MapLibre filter of a layer: its kind of site (1 location, 0 station,
 * null both), the filter chosen and, for the layers that mark them, only the
 * sites with questions.
 * @param {0 | 1 | null} loc
 * @param {string} filter
 */
export function layerFilter(loc, filter, asks = filter === 'asks') {
  /** @type {unknown[]} */
  const parts = [];
  if (loc !== null) parts.push(['==', ['get', 'loc'], loc]);
  if (filter === 'photo' || filter === 'missing') parts.push(['==', ['get', 'ph'], filter === 'photo' ? 1 : 0]);
  if (asks) parts.push(['==', ['get', 'q'], 1]);
  return ['all', ...parts];
}

// Navy and amber; in high contrast, filled black or hollow, and 1.5 times
// larger, so the difference never rests on colour.
export const pins = (/** @type {boolean} */ contrast) => (contrast
  ? {
    scale: 1.5, text: 13,
    photo: { fill: '#000000', stroke: '#FFFFFF', width: 2, label: '#FFFFFF', radius: 6.5, dot: 3.5, dotWidth: 1 },
    none: { fill: '#FFFFFF', stroke: '#000000', width: 3, label: '#000000', radius: 5.5, dot: 3, dotWidth: 1.75 },
  }
  : {
    scale: 1, text: 10,
    photo: { fill: '#2C4A6B', stroke: '#FFFFFF', width: 1.5, label: '#FFFFFF', radius: 4, dot: 2.5, dotWidth: 0.75 },
    none: { fill: '#F2B33D', stroke: '#1F3650', width: 1.5, label: '#1F3650', radius: 4, dot: 2.5, dotWidth: 0.5 },
  });

/** An expression with one value for sites with a photo and one for the others.
 * @param {boolean} contrast
 * @param {'fill' | 'stroke' | 'width' | 'label' | 'radius' | 'dot' | 'dotWidth'} key */
export function byPhoto(contrast, key) {
  const p = pins(contrast);
  return ['case', ['==', ['get', 'ph'], 1], p.photo[key], p.none[key]];
}

/** Circles: the stations, and every site as a dot at low zoom. */
export const circlePaint = (/** @type {boolean} */ contrast, /** @type {boolean} */ dot) => ({
  'circle-radius': byPhoto(contrast, dot ? 'dot' : 'radius'),
  'circle-color': byPhoto(contrast, 'fill'),
  'circle-stroke-color': byPhoto(contrast, 'stroke'),
  'circle-stroke-width': byPhoto(contrast, dot ? 'dotWidth' : 'width'),
});

/** A location's side in CSS px: larger with more stations in it. */
export const squareSide = (/** @type {number} */ n) => (n >= 10 ? 24 : n >= 5 ? 20 : 16);

export const squareLayout = (/** @type {boolean} */ contrast) => {
  const size = (/** @type {number} */ n) => (squareSide(n) * pins(contrast).scale) / SQUARE;
  return {
    'icon-image': 'oop-square',
    'icon-size': ['step', ['get', 'n'], size(1), 5, size(5), 10, size(10)],
    'icon-allow-overlap': true,
    'icon-ignore-placement': true,
    'text-field': ['to-string', ['get', 'n']],
    // A font of the basemap's glyphs (maptiles).
    'text-font': ['Noto Sans Medium'],
    'text-size': pins(contrast).text,
    // Where two squares overlap, one number shows, not a pile of them.
    'text-allow-overlap': false,
    'text-optional': true,
    'text-padding': 0,
  };
};

export const squarePaint = (/** @type {boolean} */ contrast) => ({
  'icon-color': byPhoto(contrast, 'fill'),
  'icon-halo-color': byPhoto(contrast, 'stroke'),
  'icon-halo-width': byPhoto(contrast, 'width'),
  'text-color': byPhoto(contrast, 'label'),
});

/** What is drawn last covers the others: sites with a question over those with
 * a photo, and those over the rest. */
export const drawOrder = ['+', ['*', 2, ['get', 'q']], ['get', 'ph']];

// The ring around a site with questions, in the colour of an answer (the same
// in Cabo Solto and its app). Violet and the navy of a site with photos are too
// close to tell apart by colour (under 2:1), so the width of the ring, the white
// on both sides of it and the larger point say it. In high contrast a «?» at its
// corner instead: a black ring would read as a site without photos, or as the
// chosen one.
export const ASK = '#7C5CE0';
export const ASK_RING = { width: 3.5, edge: 1.5, dotWidth: 2.25, dotEdge: 1 };

/** The ring of a circle: a violet disc with a white edge, over the other sites.
 * The site is drawn again on top, whole, so only what is outside it shows.
 * @param {boolean} dot */
export function askCirclePaint(dot) {
  const p = pins(false);
  const ring = dot ? ASK_RING.dotWidth : ASK_RING.width;
  const radius = (/** @type {'photo' | 'none'} */ k) => (dot ? p[k].dot + p[k].dotWidth : p[k].radius + p[k].width) + ring;
  return {
    'circle-radius': ['case', ['==', ['get', 'ph'], 1], radius('photo'), radius('none')],
    'circle-color': ASK,
    'circle-stroke-color': '#FFFFFF',
    'circle-stroke-width': dot ? ASK_RING.dotEdge : ASK_RING.edge,
  };
}

/** The ring of a location: a larger square under its own. */
export const askSquareLayout = () => {
  const more = 2 * (pins(false).photo.width + ASK_RING.width);
  const size = (/** @type {number} */ n) => (squareSide(n) + more) / SQUARE;
  return {
    'icon-image': 'oop-square',
    'icon-size': ['step', ['get', 'n'], size(1), 5, size(5), 10, size(10)],
    'icon-allow-overlap': true,
    'icon-ignore-placement': true,
  };
};
export const askSquarePaint = { 'icon-color': ASK, 'icon-halo-color': '#FFFFFF', 'icon-halo-width': ASK_RING.edge };

/** The «?» of high contrast, at the top right corner of the point; it never
 * hides, nor hides a location's number. A layer for the dots and one from
 * FULL_Z: MapLibre works `text-offset` out at the tile's whole zoom, so a step
 * at FULL_Z inside it would only come at 11.
 * @param {boolean} dot */
export const askMarkLayout = (dot) => {
  const corner = (/** @type {number} */ n) => ['literal', [squareSide(n) * pins(true).scale / 2 / 15, -squareSide(n) * pins(true).scale / 2 / 15]];
  const near = ['literal', [0.55, -0.55]];
  return {
    'text-field': '?',
    'text-font': ['Noto Sans Medium'],
    'text-size': dot ? 12 : 15,
    // Every site is a dot below FULL_Z, a location too.
    'text-offset': dot ? near
      : ['case', ['==', ['get', 'loc'], 0], near, ['step', ['get', 'n'], corner(1), 5, corner(5), 10, corner(10)]],
    'text-allow-overlap': true,
    'text-ignore-placement': true,
  };
};
export const askMarkPaint = { 'text-color': '#000000', 'text-halo-color': '#FFFFFF', 'text-halo-width': 2 };

/** Where the questions of a site are answered: the station's own page, or the
 * location's when several stations have one (its card links to each).
 * @param {string} id
 * @param {string[] | undefined} asks
 * @param {{ station: string, location: string }} paths */
export function answerPath(id, asks, paths) {
  if (!asks?.length) return null;
  const page = asks.length === 1 ? paths.station + encodeURIComponent(asks[0]) : paths.location + encodeURIComponent(id);
  return `${page}#por-confirmar`;
}

/** The rounded square as a signed distance field (MapLibre's SDF images: the
 * edge at alpha 191, 8 px of gradient), so one image takes any colour and
 * border. */
export function squareImage(radius = SQUARE * 0.27) {
  const size = SQUARE + 2 * SQUARE_BUFFER;
  const data = new Uint8ClampedArray(size * size * 4);
  const inner = SQUARE / 2 - radius;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const qx = Math.abs(x + 0.5 - size / 2) - inner;
      const qy = Math.abs(y + 0.5 - size / 2) - inner;
      const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
      data.set([255, 255, 255, 255 - 255 * (d / 8 + 0.25)], (y * size + x) * 4);
    }
  }
  return { width: size, height: size, data };
}

/** The radius of the ring around the chosen site. */
export function ringRadius(/** @type {Site} */ site, /** @type {boolean} */ contrast) {
  const ring = site[7]?.length && !contrast ? ASK_RING.width + ASK_RING.edge : 0;
  if (!isLocationSite(site[0])) return (contrast ? 10 : 7) + ring;
  return Math.round(squareSide(site[3]) * pins(contrast).scale * 0.75) + 2 + ring;
}

/** The id of the candidate closest to the tap.
 * @param {{ id: string, x: number, y: number }[]} candidates
 * @param {{ x: number, y: number }} at */
export function nearest(candidates, at) {
  let best = null;
  let least = Infinity;
  for (const c of candidates) {
    const d = (c.x - at.x) ** 2 + (c.y - at.y) ** 2;
    if (d < least) [best, least] = [c.id, d];
  }
  return best;
}

/** What a key does to the hint of the search, which covers the page: the first
 * Escape hides it, wherever in the form it is pressed, and ends there. Only in a
 * filled field is it left to the browser, which may empty it.
 * @param {{ key: string, target: unknown }} e
 * @param {boolean} hidden
 * @param {{ value: string }} field */
export function hintEscape(e, hidden, field) {
  const hide = e.key === 'Escape' && !hidden;
  return { hide, stop: hide && !(e.target === field && field.value) };
}

export const fill = (/** @type {string} */ text, /** @type {Record<string, string | number>} */ values) =>
  text.replace(/\{(\w+)\}/g, (all, k) => String(values[k] ?? all));
/** @param {readonly string[]} pair @param {number} n */
export const plural = (pair, n) => fill(pair[n === 1 ? 0 : 1], { n });

/** A static link with the photo's id, so a replaced main photo is not shown
 * from the browser's cache under the new credit (shownPicture, src/pages.ts). */
export const shownPhoto = (/** @type {{ photoId?: string, sizes: { main: { url: string } } }} */ photo) =>
  photo.sizes.main.url + (photo.photoId ? `?v=${encodeURIComponent(photo.photoId.slice(0, 8))}` : '');

/**
 * What the panel counts of a station (GET /api/v1/stations/{id}): its photos,
 * main and others, and the sockets still without one.
 * @param {{ photo: { photoId?: string, target: string, panoramax: string | null } | null,
 *   photos: { id: string }[], points: { photo: { photoId?: string, target: string, panoramax: string | null } | null }[] }} body
 */
export function stationSummary(body) {
  const mains = [body.photo, ...body.points.map((p) => p.photo)].filter((p) => p !== null);
  return {
    photos: new Set([...mains.map((p) => p.photoId ?? p.target), ...body.photos.map((p) => p.id)]).size,
    sockets: body.points.length,
    socketsMissing: body.points.filter((p) => !p.photo).length,
    panoramax: mains.find((p) => p.panoramax)?.panoramax ?? null,
  };
}

/**
 * What the panel counts of a location (GET /api/v1/locations/{id}): stations
 * with a photo, its own photos, the parts nobody sent yet (as on its page) and,
 * in a hub, its charging areas and the stations outside them.
 * @param {{ level: string, photo: object | null, photos: { part: string }[],
 *   stations: { id: string, operator: string | null, hasPhoto: boolean }[],
 *   stationAreas: { id: string, name: string | null, floor: string | null, stations: string[], photo: object | null, photos: object[] }[] }} body
 */
export function locationSummary(body) {
  const part = (/** @type {string} */ p) => (p === 'entrance' || p === 'signs' ? p : 'overview');
  const has = new Set(/** @type {string[]} */ (body.photos.map((p) => part(p.part))));
  if (body.photo) has.add('overview');
  const areas = body.level === 'hub' ? body.stationAreas.filter((a) => a.stations.length) : [];
  const inArea = new Set(areas.flatMap((a) => a.stations));
  return {
    stations: body.stations.length,
    withPhoto: body.stations.filter((s) => s.hasPhoto).length,
    // Every area's, also one with no public stations: the map counts its photo.
    ownPhotos: [body, ...(body.level === 'hub' ? body.stationAreas : [])].reduce((n, l) => n + (l.photo ? 1 : 0) + l.photos.length, 0),
    missing: ['overview', 'entrance', 'signs'].filter((p) => !has.has(p)),
    areas: areas.map((a) => ({
      id: a.id,
      name: a.name,
      floor: a.floor,
      stations: a.stations.length,
      operators: [...new Set(body.stations.filter((s) => a.stations.includes(s.id)).map((s) => s.operator).filter(Boolean))],
    })),
    outside: areas.length ? body.stations.filter((s) => !inArea.has(s.id)).map((s) => s.id) : [],
  };
}

export const withinLimits = (/** @type {{ lat: number, lon: number }} */ { lat, lon }) =>
  lon >= LIMITS[0][0] && lon <= LIMITS[1][0] && lat >= LIMITS[0][1] && lat <= LIMITS[1][1];

/**
 * What the home page search does with what was typed: coordinates are read
 * here; words go to the stations search, and those without a space may be a
 * socket's code too.
 * @param {string} input
 * @returns {{ kind: 'coords', lat: number, lon: number, inside: boolean } | { kind: 'words', q: string, code: boolean }}
 */
export function readQuery(input) {
  const q = input.trim();
  const xy = parseCoords(q);
  if (xy) return { kind: 'coords', ...xy, inside: withinLimits(xy) };
  return { kind: 'words', q, code: !/\s/.test(q) };
}

/** The heading of a list of results: a full one may not be all of them.
 * @param {{ found: readonly string[], foundTop: string }} t
 * @param {number} n */
export const foundText = (t, n) => (n >= LISTED ? fill(t.foundTop, { n }) : plural(t.found, n));

/** The heading when locations were found too (k of them, n stations).
 * @param {{ found: readonly string[], foundTop: string, foundLocations: readonly string[], locationsN: readonly string[], foundBoth: string }} t
 * @param {number} n @param {number} k */
export const foundAllText = (t, n, k) => (!k ? foundText(t, n)
  : !n ? plural(t.foundLocations, k)
    : fill(t.foundBoth, { k: plural(t.locationsN, k), s: foundText(t, n).replace(/^./, (c) => c.toLowerCase()) }));

/** At most this many locations listed next to the stations, as on /pesquisa. */
export const LOCATIONS_LISTED = 10;

/** The id a typed location code names (hub-W123 -> HUB-w123), or null. */
export function locationIdOf(/** @type {string} */ raw) {
  const m = /^(hub|est)-([wr])(\d{1,15})$/i.exec(raw.trim());
  return m ? `${m[1].toUpperCase()}-${m[2].toLowerCase()}${m[3]}` : null;
}

/**
 * The locations among the loaded map sites that match what was typed, the way
 * /pesquisa finds them (src/locations.ts): a location code or an OSM way or
 * relation is that location; otherwise every word (two letters or digits at
 * least, «Portugal» dropped next to others) must start a word of its name or
 * id, without accents. No request: the sites are already on the map. Only the
 * top level is there (a hub, or a station area outside one).
 * @param {Iterable<Site>} sites
 * @param {string} raw
 * @param {number} [limit]
 */
export function findLocations(sites, raw, limit = LOCATIONS_LISTED) {
  const all = [...sites].filter((s) => isLocationSite(s[0]));
  const row = (/** @type {Site} */ s) => ({ id: s[0], name: s[5], lat: s[1], lon: s[2], stations: s[3], location: true });
  const code = locationIdOf(raw);
  // A bare w123 or r125 may also be a word, so it goes on to the words
  // below as a whole token, like locationQuery (src/types.ts).
  const bare = /^[wr]\d+$/i.test(raw.trim());
  const osm = bare ? null : raw.trim().match(/^(?:https?:\/\/)?(?:www\.)?(?:openstreetmap|osm)\.org\/(way|relation)\/(\d+)(?:[/?#].*)?$/i)
    ?? raw.trim().match(/^(?:osm[-:/\s]+)?(way|relation|rel|w|r)[-:/\s]?(\d+)$/i);
  const ids = code ? [code]
    : osm ? (osm[1].toLowerCase().startsWith('w') ? [`HUB-w${osm[2]}`, `EST-w${osm[2]}`] : [`HUB-r${osm[2]}`])
      : null;
  if (ids) return all.filter((s) => ids.includes(s[0])).map(row);
  const words = foldText(raw).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2);
  const places = words.filter((w) => w !== 'portugal');
  const tokens = (places.length ? places : words).slice(0, 6);
  if (!tokens.length) return [];
  const q = tokens.join(' ');
  /** @type {{ rank: number, name: string, s: Site }[]} */
  const hits = [];
  for (const s of all) {
    const name = s[5] ? foldText(s[5]) : '';
    const hay = `${name} ${foldText(s[0])}`.split(/[^\p{L}\p{N}]+/u);
    if (!tokens.every((w) => hay.some((h) => (bare ? h === w : h.startsWith(w))))) continue;
    hits.push({ rank: name.startsWith(q) ? 0 : 1, name, s });
  }
  hits.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name) || (a.s[0] < b.s[0] ? -1 : 1));
  return hits.slice(0, limit).map((h) => row(h.s));
}

/** The site id an OSM reference names (a link, `way/123`, `w123`), or null. */
function osmSiteId(/** @type {string} */ s) {
  const osm = s.trim().match(/^(?:https?:\/\/)?(?:www\.)?(?:openstreetmap|osm)\.org\/(node|way)\/(\d+)(?:[/?#].*)?$/i)
    ?? s.trim().match(/^(?:osm[-:/\s]+)?(node|way|[nw])[-:/\s]?(\d+)$/i);
  if (!osm) return null;
  return `OSM-${osm[1].toLowerCase().startsWith('n') ? 'n' : 'w'}${osm[2]}`;
}

/** The id of the only result, when it is what was typed (in any case) or its OSM element. */
export function exactStation(/** @type {{ id: string }[]} */ results, /** @type {string} */ q) {
  if (results.length !== 1) return null;
  const id = results[0].id;
  const s = q.trim();
  if (id.toUpperCase() === s.toUpperCase()) return id;
  if (/^OSM-[nw]\d+$/.test(id) && id === osmSiteId(s)) return id;
  return null;
}

/**
 * The stations of GET /api/v1/evses/{evse}, as search results: one, or each
 * candidate's when the code repeats (300).
 * @param {{ station?: any, candidates?: { station: any }[] }} body
 */
export function evseStations(body) {
  const found = new Map((body.candidates ?? [body]).map(({ station: s }) =>
    [s.id, { id: s.id, name: s.name, operator: s.operator }]));
  return [...found.values()];
}

/** A result with where GET /api/v1/stations/{id} says it is, and its state.
 * @template {object} R
 * @param {R} row
 * @param {{ municipality: string | null, lat: number, lon: number, status?: string,
 *   lifecycle?: string | null, inServiceOnOsm?: boolean, removedOnOsm?: boolean }} station */
export const placed = (row, { municipality, lat, lon, status, lifecycle, inServiceOnOsm, removedOnOsm }) =>
  ({ ...row, municipality, lat, lon, status, lifecycle, inServiceOnOsm, removedOnOsm });

/**
 * The box around the results, as MapLibre takes it ([[west, south], [east,
 * north]]), or null when none has coordinates.
 * @param {{ lat?: number | null, lon?: number | null }[]} points
 */
export function fitBox(points) {
  const at = points.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));
  if (!at.length) return null;
  const lats = at.map((p) => Number(p.lat));
  const lons = at.map((p) => Number(p.lon));
  return [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]];
}

/** A place's box (public/nominatim.js) as MapLibre takes it. */
export const placeBox = (/** @type {import('./nominatim.js').Box} */ b) => [[b.west, b.south], [b.east, b.north]];

// What the side column shows over the recent photos (an empty trail): at most
// the outcome of a search (results or a note), and a site over it. «Back» and
// Escape take one off.
/** @typedef {{ kind: string, busy?: boolean }} View */

/** A site over the search's outcome, in place of any other site. A search
 * still under way is given up.
 * @template {View} V
 * @param {V[]} trail
 * @param {V} site */
export const openSite = (trail, site) => [...trail.filter((v) => v.kind !== 'site' && !v.busy), site];
/** @template {View} V @param {V[]} trail */
export const goBack = (trail) => trail.slice(0, -1);

const foldText = (/** @type {string} */ s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * Light-mode client-side search over the R2 sites already loaded on the map,
 * used when /api/v1/stations returns 503 (D1 daily quota exceeded). Matches
 * every typed token against site id or name (case- and accent-insensitive).
 * @param {Iterable<Site>} sites
 * @param {string} raw
 * @param {number} [limit]
 */
export function searchSites(sites, raw, limit = LISTED) {
  const q = foldText(raw.trim());
  // One pass over an iterator (Map.values()) is all there is: keep the rows.
  const all = [...sites];
  const osmId = osmSiteId(raw);
  if (osmId) {
    for (const s of all) {
      if (s[0] === osmId) return [{ id: s[0], name: s[5], lat: s[1], lon: s[2], operator: null, municipality: null, ...(s[6] ? { lifecycle: s[6] } : {}) }];
    }
  }
  const tokens = q.split(/\s+/).filter((w) => w.length >= 2);
  if (!tokens.length) return [];
  /** @type {{ rank: number, row: { id: string, name: string | null, lat: number, lon: number, operator: null, municipality: null, lifecycle?: string } }[]} */
  const hits = [];
  for (const s of all) {
    const id = foldText(s[0]);
    const name = s[5] ? foldText(s[5]) : '';
    const hay = name ? `${id} ${name}` : id;
    if (!tokens.every((w) => hay.includes(w))) continue;
    const rank = id === q ? 0 : id.startsWith(q) ? 1 : name.startsWith(q) ? 2 : 3;
    hits.push({ rank, row: { id: s[0], name: s[5], lat: s[1], lon: s[2], operator: null, municipality: null, ...(s[6] ? { lifecycle: s[6] } : {}) } });
  }
  hits.sort((a, b) => a.rank - b.rank || (a.row.id < b.row.id ? -1 : 1));
  return hits.slice(0, limit).map((h) => h.row);
}

/** Returns the path, query and hash with `q` set, or removed when blank or coordinates. */
export function searchUrl(/** @type {string} */ href, /** @type {string} */ q) {
  const url = new URL(href);
  const clean = q.trim();
  if (clean && readQuery(clean).kind !== 'coords') url.searchParams.set('q', clean);
  else url.searchParams.delete('q');
  return `${url.pathname}${url.search}${url.hash}`;
}
