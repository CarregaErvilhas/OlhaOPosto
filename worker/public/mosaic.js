// @ts-check
// How coarse the mosaic over each area is, and in what order they are drawn
// (zones.js). Apart from the canvas, so the tests read it without a browser.

/** @typedef {{ x: number, y: number, w: number, h: number }} Area fractions of the photo */

/**
 * The side of a block, in pixels of a W × H photo: about 8 across the longer
 * side of the area, so a number plate ends up with one for each character.
 * @param {Area} z @param {number} W @param {number} H
 */
export const blockSize = (z, W, H) => Math.max(6, Math.round(Math.max(Math.round(z.w * W), Math.round(z.h * H)) / 8));

/**
 * The areas in the order to draw them, the coarsest last. Each mosaic is made
 * from the photo as it was: a small area drawn over a large one would replace
 * its blocks with much finer ones, and bring detail back.
 * @template {Area} T
 * @param {T[]} areas @param {number} W @param {number} H
 * @returns {T[]}
 */
export const drawOrder = (areas, W, H) => [...areas].sort((a, b) => blockSize(a, W, H) - blockSize(b, W, H));
