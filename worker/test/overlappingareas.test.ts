import assert from 'node:assert/strict';
import { test } from 'node:test';

// Just enough of a canvas for public/zones.js: one grey value a pixel, the mean
// of what it covers when drawn smaller and the nearest when drawn larger.
class Canvas {
  px = new Float64Array(0);
  #w = 0;
  #h = 0;
  get width() { return this.#w; }
  set width(v) { this.#w = v; this.px = new Float64Array(this.#w * this.#h); }
  get height() { return this.#h; }
  set height(v) { this.#h = v; this.px = new Float64Array(this.#w * this.#h); }
  getContext() {
    const canvas = this;
    return {
      canvas, save() {}, restore() {},
      drawImage(from: Canvas, ...a: number[]) {
        const [sx, sy, sw, sh, dx, dy, dw, dh] = a.length === 2 ? [0, 0, from.width, from.height, a[0], a[1], from.width, from.height] : a;
        const out = canvas.px.slice();
        for (let y = 0; y < dh; y++) {
          for (let x = 0; x < dw; x++) {
            if (x + dx >= canvas.width || y + dy >= canvas.height) continue;
            const x0 = sx + Math.floor((x * sw) / dw), x1 = Math.max(x0 + 1, sx + Math.floor(((x + 1) * sw) / dw));
            const y0 = sy + Math.floor((y * sh) / dh), y1 = Math.max(y0 + 1, sy + Math.floor(((y + 1) * sh) / dh));
            let sum = 0;
            for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) sum += from.px[j * from.width + i];
            out[(y + dy) * canvas.width + x + dx] = sum / ((x1 - x0) * (y1 - y0));
          }
        }
        canvas.px = out;
      },
    };
  }
}
(globalThis as unknown as { document: unknown }).document = { createElement: () => new Canvas() };
// By a variable: the type checks of the Worker don't cover a file of the browser.
const file = '../public/zones.js';
const { hide } = await import(file) as {
  hide(ctx: unknown, base: Canvas, areas: { x: number; y: number; w: number; h: number }[]): void;
};

const W = 320;
const H = 240;
const canvas = (px: Float64Array, k = 1) => {
  const c = new Canvas();
  c.width = W * k;
  c.height = H * k;
  c.px = Float64Array.from({ length: W * k * H * k }, (_, i) => px[Math.floor(i / (W * k) / k) * W + Math.floor((i % (W * k)) / k)]);
  return c;
};
const hidden = (base: Float64Array, areas: { x: number; y: number; w: number; h: number }[], k = 1) => {
  const on = canvas(base, k);
  hide(on.getContext(), canvas(base), areas);
  return on.px;
};

test('overlapping areas never bring detail back, whatever their shape and order', () => {
  let seed = 7;
  const photo = Float64Array.from({ length: W * H }, () => (seed = (seed * 16807) % 2147483647) % 256);
  const face = { x: 0.2, y: 0.2, w: 0.5, h: 0.6 };
  const wide = { x: 0.1, y: 0.45, w: 0.8, h: 0.05 };
  const small = { x: 0.4, y: 0.4, w: 0.02, h: 0.02 };
  // The smallest area there is: a single block of 8 by 8.
  const least = { x: 128 / W, y: 96 / H, w: 8 / W, h: 8 / H };
  // What is left once the face is hidden: anything drawn later can only come from this.
  const safe = hidden(photo, [face]);
  assert.notDeepEqual(safe, photo);
  for (const later of [[wide], [small], [least], [wide, small], [small, wide], [least, wide, small]]) {
    assert.deepEqual(hidden(photo, [face, ...later]), hidden(safe, later));
    // The larger file has the same blocks as the preview.
    const large = hidden(photo, [face, ...later], 2);
    const preview = hidden(photo, [face, ...later]);
    for (let y = 60; y < 180; y++) for (let x = 70; x < 220; x++) assert.equal(large[y * 2 * W * 2 + x * 2], preview[y * W + x]);
  }
  // Blocks that cross, taller on one and wider on the other, also the other way round.
  assert.deepEqual(hidden(photo, [wide, face]), hidden(hidden(photo, [wide]), [face]));
  assert.deepEqual(hidden(photo, []), photo);
  // Two of the smallest, half over each other: the second has one value, made from what the first left.
  const two = hidden(photo, [least, { ...least, x: 132 / W }]);
  assert.equal(new Set(Array.from({ length: 8 }, (_, i) => two[100 * W + 132 + i])).size, 1);
  assert.equal(new Set(Array.from({ length: 4 }, (_, i) => two[100 * W + 128 + i])).size, 1);
});
