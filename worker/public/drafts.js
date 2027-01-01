// @ts-check
// What the person has done to each photo on the upload page, kept while
// another one is open, and what each still needs before it can be sent
// (issue #277). Plain JavaScript so the page loads it as is and the tests
// import the same file.
import { nextUnsent } from './queue.js';

/**
 * @typedef {{ kind: string, id?: string, name?: string | null, ref?: string | null, lat: number, lon: number, carrier?: string }} Place
 * @typedef {object} Draft
 * @property {Place | null} place one object for every photo of the same place
 * @property {string | null} category posto, tomada, chapa or local
 * @property {string | null} socket
 * @property {string} part
 * @property {boolean} faces the search for faces and number plates is over (or was not wanted)
 * @property {boolean} noPeople «no readable faces or number plates», said of this photo
 */

/**
 * The first thing a photo still needs, in the order the page asks; null once
 * it can be sent. A photo never opened has no draft: nobody looked at it.
 * @param {Draft | undefined} d
 */
export function missing(d) {
  if (!d) return 'open';
  if (!d.place) return 'place';
  if (!d.category) return 'category';
  if (d.category === 'tomada' && !d.socket) return 'socket';
  if (!d.faces) return 'faces';
  return d.noPeople ? null : 'privacy';
}

/**
 * The next photo with something missing, after `current` and then from the
 * start, or -1: the ones sent or ready need nothing more.
 * @template T
 * @param {T[]} queue
 * @param {number} current
 * @param {(file: T) => boolean} isSent
 * @param {(file: T) => Draft | undefined} draftOf
 */
export const nextToFinish = (queue, current, isSent, draftOf) =>
  nextUnsent(queue, current, (f) => isSent(f) || missing(draftOf(f)) === null);

/**
 * Where the photo goes and what was confirmed, as POST /api/v1/photos takes
 * it. `license` is said once, for the photos sent together.
 * @param {Draft & { place: Place }} d
 * @param {boolean} license
 */
export function askedFor({ place, category, socket, part, noPeople }, license) {
  const kind = category === 'chapa' ? 'plate' : 'photo';
  const consents = { license, no_people: noPeople };
  if (place.kind === 'new') {
    return { new_station: { name: place.name, ref: place.ref ?? null, lat: place.lat, lon: place.lon }, kind, ...consents };
  }
  const local = place.kind === 'location';
  const station = local ? place.carrier : place.id;
  return {
    station,
    target: category === 'tomada' ? socket : station,
    kind,
    location: local ? place.id : null,
    part: local ? part : null,
    ...consents,
  };
}

/**
 * The page's code for an answer that is not a success. The service failing
 * (the database, or a gateway that answers with no JSON) is not the photo's
 * fault: it reads as that, whatever the answer says.
 * @param {number} status
 * @param {string | undefined} code `error` in the answer, if it had one
 */
export function errorCode(status, code) {
  if (code && (status < 500 || FOR_ALL.has(code))) return code;
  return status === 503 ? 'unavailable' : status >= 500 ? 'upload_failed' : 'other';
}

// Errors about the account or the service, not the photo: the next one would
// get the same answer, so the rest of the photos wait.
const FOR_ALL = new Set(['uploads_closed', 'turnstile', 'sign_in_required', 'daily_limit', 'too_fast', 'unavailable', 'upload_failed']);
export const stopsAll = (/** @type {string} */ code) => FOR_ALL.has(code);
