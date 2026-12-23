// Are the sizes of a staged photo the same picture? The upload page makes them
// all from one image, but the server only checks that they have the same shape
// (src/photos.ts), and all are published: thumb, main and full as the static
// links, the largest on Panoramax. The upload page itself also compares the
// largest with what the person saw (public/upload.js). The moderation queue shows
// the thumb, so public/moderation.js draws each size on a small grid and
// compares them here, to warn when one size is a different picture.
// Apart from the page, so the tests read it without a browser.

/** Side of the grid each size is drawn on. */
export const GRID = 24;
/** Mean luma difference (0–255) above which two sizes are not the same picture. */
export const MAX_DIFF = 18;

/**
 * Mean absolute luma difference between two RGBA grids of the same size.
 * @param {ArrayLike<number>} a
 * @param {ArrayLike<number>} b
 */
export function lumaDiff(a, b) {
  if (a.length !== b.length || a.length % 4 || !a.length) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) {
    const la = 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2];
    const lb = 0.299 * b[i] + 0.587 * b[i + 1] + 0.114 * b[i + 2];
    sum += Math.abs(la - lb);
  }
  return sum / (a.length / 4);
}

/**
 * True when every size is close enough to the largest one.
 * @param {ArrayLike<number>[]} grids the RGBA grids, largest size first
 */
export function samePicture(grids) {
  return grids.slice(1).every((g) => lumaDiff(grids[0], g) <= MAX_DIFF);
}

// What the queue does with one photo's grids (null: that size did not
// load in time): 'same' frees its bulk box, 'mismatch' shows the warning,
// 'unverified' says the check could not run. Both keep it out of the bulk.
/**
 * @param {(ArrayLike<number> | null)[]} grids the RGBA grids, largest size first
 * @returns {'same' | 'mismatch' | 'unverified'}
 */
export function verdict(grids) {
  if (!grids.every(Boolean)) return 'unverified';
  return samePicture(/** @type {ArrayLike<number>[]} */ (grids)) ? 'same' : 'mismatch';
}
