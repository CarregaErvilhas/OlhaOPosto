import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { blockSize, drawOrder } from '../public/mosaic.js';

const face = { x: 0.2, y: 0.2, w: 0.4, h: 0.4 };
const eye = { x: 0.3, y: 0.3, w: 0.05, h: 0.05 };

test('blocks: about 8 across the longer side, never under 6 px', () => {
  assert.equal(blockSize({ x: 0, y: 0, w: 0.5, h: 0.1 }, 2048, 1536), 128);
  assert.equal(blockSize({ x: 0, y: 0, w: 0.02, h: 0.02 }, 400, 300), 6);
});

test('a small area over a large one never brings detail back: the coarsest is drawn last', () => {
  for (const areas of [[face, eye], [eye, face]]) {
    const before = [...areas];
    assert.deepEqual(drawOrder(areas, 2048, 1536), [eye, face]);
    // The list on the page keeps its order, and its numbers.
    assert.deepEqual(areas, before);
  }
});

test('zones.js draws every mosaic in that order', () => {
  const src = readFileSync(join(import.meta.dirname, '..', 'public', 'zones.js'), 'utf8');
  // Its definition and the one call, in hide().
  assert.equal(src.split('pixelate(').length - 1, 2);
});
