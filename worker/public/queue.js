// @ts-check
// The photos picked on the upload page, one list for the button and the drop
// zone. `current` is the photo that is open; `length` means all are handled.
// Plain JavaScript so the page loads it as is and the tests import the same
// file.

/** @typedef {{ name: string, size: number, lastModified: number }} Picked */

/** @param {Picked} f */
const key = (f) => JSON.stringify([f.name, f.size, f.lastModified]);

/**
 * The new photos go to the end; one already in the list is left out.
 * @template {Picked} T
 * @param {T[]} queue
 * @param {T[]} files
 */
export function addPhotos(queue, files) {
  const seen = new Set(queue.map(key));
  /** @type {T[]} */
  const added = [];
  /** @type {T[]} */
  const repeated = [];
  for (const f of files) {
    if (seen.has(key(f))) repeated.push(f);
    else {
      seen.add(key(f));
      added.push(f);
    }
  }
  return { queue: [...queue, ...added], added, repeated };
}

/**
 * Whether to open the first added photo now: nothing is open, or the last one
 * is finished (sent, or it could not be opened). Otherwise the open photo and
 * what the person did to it stay as they are.
 * @param {number} length the list's length before adding
 * @param {number} current
 * @param {boolean} finished
 */
export function opensAdded(length, current, finished) {
  return current >= length || current < 0 || (finished && current === length - 1);
}

/**
 * The next photo still to send, after `current` and then from the start, or -1.
 * `withCurrent`: after a removal, `current` is the photo before the removed
 * one, not the open one, so it counts too.
 * @template T
 * @param {T[]} queue
 * @param {number} current
 * @param {(file: T) => boolean} isSent
 * @param {boolean} [withCurrent]
 */
export function nextUnsent(queue, current, isSent, withCurrent = false) {
  for (let i = Math.max(0, current + 1); i < queue.length; i++) {
    if (!isSent(queue[i])) return i;
  }
  const end = Math.min(withCurrent ? current + 1 : current, queue.length);
  for (let i = 0; i < end; i++) {
    if (!isSent(queue[i])) return i;
  }
  return -1;
}

/**
 * The list without the photo at `index`. `reopen`: it was the open one, so the
 * photo now at `current` has to be opened.
 * @template T
 * @param {T[]} queue
 * @param {number} current
 * @param {number} index
 */
export function removePhoto(queue, current, index) {
  return {
    queue: queue.filter((_, i) => i !== index),
    current: index < current ? current - 1 : current,
    reopen: index === current,
  };
}

/**
 * What the photo being opened does with the place (station or location) of the
 * photo before it. «keep»: its GPS says it was taken there, so the place comes
 * chosen. «offer»: it has no GPS, as most photos sent from an Android, so
 * nothing says where it was taken: the place is one tap away, but only the
 * person chooses it. null: there is no such place, or the photo was taken
 * elsewhere.
 * @param {boolean} hadPlace a photo before this one had a place, in this visit
 * @param {number | null} metres from the photo to that place; null without GPS
 * @param {number} radius
 * @returns {'keep' | 'offer' | null}
 */
export function previousStation(hadPlace, metres, radius) {
  if (!hadPlace) return null;
  if (metres === null) return 'offer';
  return metres < radius ? 'keep' : null;
}

/**
 * Where «Send another photo of this station» goes after a send: the upload page again, with
 * the target of the last photo sent chosen, as the links of a station or
 * location page do. A socket keeps its station; a location keeps the station
 * it was sent with, for when the location is gone by the next visit. With
 * photos of several targets in one visit, the last one wins.
 * @param {string} path the upload page (pt or en)
 * @param {{ station: string | null, target: string | null, location: string | null }} sent
 */
export function anotherHref(path, sent) {
  const params = new URLSearchParams();
  if (sent.location) params.set('local', sent.location);
  if (sent.station) params.set('posto', sent.station);
  if (sent.station && sent.target && sent.target !== sent.station && !sent.location) params.set('tomada', sent.target);
  return params.size ? `${path}?${params}` : path;
}

/**
 * The page of the station a photo was sent for, to look at it after sending
 * (issue #190): `/postos/<id>` in Portuguese, `/en/stations/<id>` in English,
 * told apart by the upload page's own path (`/enviar` or `/en/upload`).
 * null when no station is known.
 * @param {string} path the upload page (pt or en)
 * @param {string | null} station
 */
export function stationPageHref(path, station) {
  if (!station) return null;
  const base = path.startsWith('/en/') ? '/en/stations/' : '/postos/';
  return base + encodeURIComponent(station);
}

/**
 * The page of the location a photo was sent for, as stationPageHref.
 * @param {string} path the upload page (pt or en)
 * @param {string | null} location
 */
export function locationPageHref(path, location) {
  if (!location) return null;
  return (path.startsWith('/en/') ? '/en/locations/' : '/locais/') + encodeURIComponent(location);
}
