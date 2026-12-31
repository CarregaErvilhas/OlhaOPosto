// @ts-check
// The place a photo goes to, a station or a location, chosen on the upload
// page before or after the photo: how results are ordered, what the page says
// is already there, and the link that brings the choice back. Plain
// JavaScript so the page loads it as is and the tests import the same file.

const R = 6371008.8;
const rad = (/** @type {number} */ d) => (d * Math.PI) / 180;

/**
 * Metres between two points.
 * @param {{ lat: number, lon: number }} a
 * @param {{ lat: number, lon: number }} b
 */
export function metresBetween(a, b) {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Search results with how far each is from `at`, nearest first. A location is
 * as far as its nearest station, when the search says which one that is.
 * Without a position (a text search with no GPS anywhere), the search's order.
 * @template {{ lat: number, lon: number, nearest?: { lat: number, lon: number } }} T
 * @param {T[]} results
 * @param {{ lat: number, lon: number } | null} at
 * @returns {(T & { d: number | null })[]}
 */
export function byDistance(results, at) {
  const rows = results.map((r) => ({ ...r, d: at ? metresBetween(at, r.nearest ?? r) : null }));
  return at ? rows.sort((a, b) => Number(a.d) - Number(b.d)) : rows;
}

/** A position as the API gets it: about 100 m, all that a logged URL gives away.
 * @param {{ lat: number, lon: number }} at */
export const rounded = ({ lat, lon }) => `lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}`;

/**
 * The query that opens the upload page with this place chosen, as the links of
 * the station and location pages do; '' for none, or for a station still to be
 * created.
 * @param {{ kind: string, id?: string } | null} place
 * @param {string | null} [socket] the socket chosen, for a station
 */
export function placeQuery(place, socket = null) {
  if (!place?.id) return '';
  const params = new URLSearchParams(place.kind === 'location' ? { local: place.id } : { posto: place.id });
  if (place.kind === 'station' && socket) params.set('tomada', socket);
  return params.toString();
}

/** @typedef {{ id: string, thumb: string, main: boolean }} Shot */

/**
 * The published photos of a station or a location, main ones first, each once:
 * a socket's main photo is often the station's too.
 * @param {any} body GET /api/v1/stations/{id} or /api/v1/locations/{id}
 * @returns {Shot[]}
 */
export function publishedPhotos(body) {
  /** @type {Map<string, Shot>} */
  const found = new Map();
  for (const m of [body.photo, ...(body.points ?? []).map((/** @type {any} */ p) => p.photo)]) {
    const id = m && (m.photoId ?? m.target);
    if (id && !found.has(id)) found.set(id, { id, thumb: m.sizes.thumb.url + (m.photoId ? `?v=${encodeURIComponent(m.photoId)}` : ''), main: true });
  }
  for (const p of body.photos ?? []) if (!found.has(p.id)) found.set(p.id, { id: p.id, thumb: p.thumb, main: false });
  return [...found.values()];
}

/**
 * The station a photo of a location is sent with (the server asks for one):
 * the nearest to where the photo was taken, when known, else the location's
 * own choice (locationPreset in codes.js).
 * @param {{ carrier: string, stations: Set<string> }} location
 * @param {{ id: string }[]} near stations around the photo, nearest first
 */
export const carrierFor = (location, near) => near.find((s) => location.stations.has(s.id))?.id ?? location.carrier;
