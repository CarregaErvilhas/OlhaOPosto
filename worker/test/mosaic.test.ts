import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { MIN_BLOCK, blocks, drawOrder, pixelBox } from '../public/mosaic.js';

const face = { x: 0.2, y: 0.2, w: 0.4, h: 0.4 };
const eye = { x: 0.3, y: 0.3, w: 0.05, h: 0.05 };

test('the mosaic covers every pixel they touch', () => {
  assert.deepEqual(pixelBox({ x: 0.1, y: 0.1, w: 0.2, h: 0.1 }, 1000, 500), { x: 100, y: 50, w: 200, h: 50 });
  assert.deepEqual(pixelBox({ x: 0.1004, y: 0.1, w: 0.2002, h: 0.1 }, 1000, 500), { x: 100, y: 50, w: 201, h: 50 });
  assert.deepEqual(pixelBox({ x: 1, y: 1, w: 0, h: 0 }, 1000, 500), { x: 999, y: 499, w: 1, h: 1 });
  assert.deepEqual(pixelBox({ x: 0, y: 0, w: 1, h: 1 }, 1000, 500), { x: 0, y: 0, w: 1000, h: 500 });
});

test('the mosaic has at most 8 blocks across, and none under 8 px', () => {
  assert.deepEqual(blocks(400, 100), { across: 8, down: 2 });
  assert.deepEqual(blocks(100, 300), { across: 2, down: 8 });
  // A far number plate, and the smallest area there is.
  assert.deepEqual(blocks(41, 9), { across: 5, down: 1 });
  assert.deepEqual(blocks(8, 8), { across: 1, down: 1 });
  for (let w = 1; w < 300; w++) for (const h of [1, 9, 31, 150]) {
    const { across, down } = blocks(w, h);
    assert.ok(across <= 8 && down <= 8);
    assert.ok(across === 1 || w / across >= 8);
    assert.ok(down === 1 || h / down >= 8);
  }
});

test('a small area over a large one never brings detail back: the coarsest is drawn last', () => {
  for (const areas of [[face, eye], [eye, face]]) {
    const before = [...areas];
    assert.deepEqual(drawOrder(areas, 2048, 1536), [eye, face]);
    // The list on the page keeps its order, and its numbers.
    assert.deepEqual(areas, before);
  }
});

test('the order comes from the blocks as they are drawn, down to the smallest areas', () => {
  const [W, H] = [2048, 1536];
  const px = (w: number, h: number) => ({ x: 0.5, y: 0.5, w: w / W, h: h / H });
  // The smallest area there is: one block of 8 by 8.
  const least = px(MIN_BLOCK, MIN_BLOCK);
  const last = (a: typeof least, b: typeof least) => {
    for (const both of [[a, b], [b, a]]) assert.equal(drawOrder(both, W, H)[1], a);
  };
  // 1 block of 15 × 8, and 5 × 1 of 8.2 × 9 on a far number plate.
  last(px(15, 8), least);
  last(px(41, 9), least);
  // 15 × 15 is a single block; 16 × 16 has four of 8 × 8.
  last(px(15, 15), px(16, 16));
  last(px(15, 15), px(41, 9));
  // Whatever the two, what shows where they overlap is never finer than either.
  const size = (z: typeof least) => {
    const b = pixelBox(z, W, H);
    const n = blocks(b.w, b.h);
    return (b.w * b.h) / (n.across * n.down);
  };
  for (let w = 8; w < 200; w += 7) for (let h = 8; h < 120; h += 5) {
    const other = px(w, h);
    const top = drawOrder([other, px(33, 20)], W, H)[1];
    assert.ok(size(top) >= size(other) && size(top) >= size(px(33, 20)));
  }
});

test('zones.js draws every mosaic in that order', () => {
  const src = readFileSync(join(import.meta.dirname, '..', 'public', 'zones.js'), 'utf8');
  // Its definition and the one call, in hide().
  assert.equal(src.split('pixelate(').length - 1, 2);
});
