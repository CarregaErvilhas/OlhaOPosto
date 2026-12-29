// @ts-check
// The one place that asks OpenStreetMap's Nominatim for an address or a town:
// the place search of the upload map (upload.js) and the home page search when
// no station matches (homemap.js). As its usage policy asks: only on submit
// (never per keystroke), at most one request a second, limited to Portugal.
// The browser identifies the site with the Referer (origin only).

export const NOMINATIM = 'https://nominatim.openstreetmap.org';
const GAP_MS = 1100;
const TIMEOUT_MS = 20_000;
let lastAt = 0;
let queue = Promise.resolve(false);

/** Only text with a letter is sent: numbers and symbols alone may be
 * coordinates badly typed. */
export const mayAsk = (/** @type {string} */ q) => /\p{L}/u.test(q);

/** @typedef {{ south: number, north: number, west: number, east: number }} Box */
/** @typedef {{ name: string, lat: number, lon: number, bbox: Box | null }} Place */

/** @returns {Place | null} */
export function readPlace(/** @type {any} */ hit) {
  const lat = Number(hit?.lat);
  const lon = Number(hit?.lon);
  if (!hit || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  // Nominatim's order: south, north, west, east.
  const b = hit.boundingbox?.map(Number);
  const bbox = b?.length === 4 && b.every(Number.isFinite) ? { south: b[0], north: b[1], west: b[2], east: b[3] } : null;
  return { name: String(hit.display_name ?? ''), lat, lon, bbox };
}

/**
 * The first place Nominatim finds for q, or null when it finds none (or q is
 * not sent). Undefined when `current` says a newer search replaced this one
 * while it waited its turn: nothing was sent.
 * @param {string} q
 * @param {{ lang: string, current: () => boolean, asking?: () => void,
 *   get?: (url: string, init: any) => Promise<{ ok: boolean, status: number, json: () => Promise<any> }> }} options
 * @returns {Promise<Place | null | undefined>}
 */
export async function findPlace(q, { lang, current, asking, get = fetch }) {
  if (!mayAsk(q)) return null;
  // Turns reserve the next request slot one at a time; recheck the gap after
  // every wait, in case the clock rounds or another turn already took it.
  const turn = queue.then(async () => {
    let wait = lastAt + GAP_MS - Date.now();
    while (wait > 0) {
      await new Promise((ok) => setTimeout(ok, wait));
      wait = lastAt + GAP_MS - Date.now();
    }
    if (!current()) return false;
    lastAt = Date.now();
    return true;
  });
  queue = turn.catch(() => false);
  if (!(await turn)) return undefined;
  asking?.();
  const url = `${NOMINATIM}/search?format=jsonv2&limit=1&countrycodes=pt` +
    `&accept-language=${lang === 'pt' ? 'pt-PT' : 'en'}&q=${encodeURIComponent(q.slice(0, 200))}`;
  const res = await get(url, { referrerPolicy: 'strict-origin', credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error('nominatim ' + res.status);
  const [hit] = await res.json();
  return readPlace(hit);
}
