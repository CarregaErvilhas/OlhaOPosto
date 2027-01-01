// @ts-check
// The mosaic over each area to blur: what it covers, how coarse it is, and in
// what order they are drawn (zones.js). Apart from the canvas, so the tests
// read it without a browser.

/** @typedef {{ x: number, y: number, w: number, h: number }} Area fractions of the photo */

/** The smallest side of a block, in pixels of the photo. With finer ones, small
 * areas side by side would leave the text under them readable. */
export const MIN_BLOCK = 8;

/** @param {number} v @param {number} lo @param {number} hi */
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * The pixels of a W × H photo an area covers: outwards, so that none it touches
 * is left out.
 * @param {Area} z @param {number} W @param {number} H
 */
export function pixelBox(z, W, H) {
  // Not a whole pixel more for an error in the last decimals.
  const tiny = 1e-6;
  const x = clamp(Math.floor(z.x * W + tiny), 0, W - 1);
  const y = clamp(Math.floor(z.y * H + tiny), 0, H - 1);
  return {
    x, y, w: clamp(Math.ceil((z.x + z.w) * W - tiny) - x, 1, W - x), h: clamp(Math.ceil((z.y + z.h) * H - tiny) - y, 1, H - y),
  };
}

/**
 * How many blocks an area of w × h pixels has: 8 across its longer side, so a
 * number plate ends up with about one for each character, or fewer when it is
 * small.
 * @param {number} w @param {number} h
 */
export function blocks(w, h) {
  const block = Math.max(MIN_BLOCK, Math.max(w, h) / 8);
  /** @param {number} side */
  const fit = (side) => Math.max(1, Math.floor(side / block + 1e-6));
  return { across: fit(w), down: fit(h) };
}

/**
 * The areas in the order to draw them, the one with the largest blocks last, as
 * they really come out. Each mosaic is made from the photo as it was: a small
 * area drawn over a large one would replace its blocks with much finer ones,
 * and bring detail back.
 * @template {Area} T
 * @param {T[]} areas @param {number} W @param {number} H
 * @returns {T[]}
 */
export function drawOrder(areas, W, H) {
  /** @param {T} z */
  const blockPixels = (z) => {
    const { w, h } = pixelBox(z, W, H);
    const { across, down } = blocks(w, h);
    return (w * h) / (across * down);
  };
  return [...areas].sort((a, b) => blockPixels(a) - blockPixels(b));
}
