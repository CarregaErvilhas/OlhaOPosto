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
/** Side of each local patch compared inside the grid (divides GRID). */
export const PATCH = 4;
/** Mean luma difference (0–255) above which two sizes are not the same picture. */
export const MAX_DIFF = 18;
/** Peak local patch mean luma difference (0–255) catching localized substitutions. */
export const MAX_PATCH_DIFF = 32;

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
 * Maximum mean absolute luma difference across PATCH x PATCH tiles of a
 * GRID x GRID RGBA buffer. Catches localized substitutions that dilute into a
 * small whole-frame average.
 * @param {ArrayLike<number>} a
 * @param {ArrayLike<number>} b
 */
export function maxPatchDiff(a, b) {
  const expected = GRID * GRID * 4;
  if (a.length !== expected || b.length !== expected) return lumaDiff(a, b);
  let worst = 0;
  for (let py = 0; py < GRID; py += PATCH) {
    for (let px = 0; px < GRID; px += PATCH) {
      let sum = 0;
      for (let dy = 0; dy < PATCH; dy++) {
        for (let dx = 0; dx < PATCH; dx++) {
          const i = ((py + dy) * GRID + (px + dx)) * 4;
          const la = 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2];
          const lb = 0.299 * b[i] + 0.587 * b[i + 1] + 0.114 * b[i + 2];
          sum += Math.abs(la - lb);
        }
      }
      const mean = sum / (PATCH * PATCH);
      if (mean > worst) worst = mean;
    }
  }
  return worst;
}

/**
 * True when every size is close enough to the largest one, both globally and
 * in every local patch.
 * @param {ArrayLike<number>[]} grids the RGBA grids, largest size first
 */
export function samePicture(grids) {
  return grids.slice(1).every((g) => lumaDiff(grids[0], g) <= MAX_DIFF && maxPatchDiff(grids[0], g) <= MAX_PATCH_DIFF);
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
