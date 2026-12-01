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
