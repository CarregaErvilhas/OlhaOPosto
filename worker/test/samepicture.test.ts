// The check public/moderation.js runs on the three sizes of a staged photo.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { GRID, MAX_DIFF, MAX_PATCH_DIFF, lumaDiff, maxPatchDiff, samePicture, verdict } from '../public/samepicture.js';

// An RGBA grid drawn by f(x, y) -> grey level.
const grid = (f: (x: number, y: number) => number) => {
  const a = new Uint8ClampedArray(GRID * GRID * 4);
  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) {
    const v = f(x, y), i = (y * GRID + x) * 4;
    a[i] = a[i + 1] = a[i + 2] = v;
    a[i + 3] = 255;
  }
  return a;
};

test('the same picture at three sizes passes, with resampling noise', () => {
  const full = grid((x, y) => (x * 10 + y * 3) % 256);
  const main = grid((x, y) => Math.min(255, ((x * 10 + y * 3) % 256) + ((x + y) % 3)));
  const thumb = grid((x, y) => Math.max(0, ((x * 10 + y * 3) % 256) - 2));
  assert.ok(samePicture([full, main, thumb]));
});

test('one size that is another picture fails', () => {
  const full = grid((x) => x * 10);
  const other = grid((x, y) => (y < GRID / 2 ? 0 : 255));
  assert.ok(lumaDiff(full, other) > MAX_DIFF);
  assert.ok(!samePicture([full, full, other]));
  assert.ok(!samePicture([full, other, full]));
});

test('grids of different sizes never match', () => {
  assert.equal(lumaDiff(new Uint8ClampedArray(8), new Uint8ClampedArray(4)), Infinity);
  assert.equal(lumaDiff(new Uint8ClampedArray(0), new Uint8ClampedArray(0)), Infinity);
});

test('verdict: a size that did not load is unverified, not a mismatch', () => {
  const a = grid((x, y) => (x * 10 + y * 3) % 256);
  const b = grid((x, y) => (y * 17) % 256);
  assert.equal(verdict([a, a, a]), 'same');
  assert.equal(verdict([a, b, a]), 'mismatch');
  assert.equal(verdict([a, null, a]), 'unverified');
  assert.equal(verdict([null, null, null]), 'unverified');
});

test('a localized patch substitution fails even when global mean luma diff stays low', () => {
  const base = grid((x, y) => (x * 7 + y * 5) % 200);
  const tampered = base.slice();
  // Replace one 4x4 patch (2.8% of pixels) with contrasting content.
  for (let y = 4; y < 8; y++) for (let x = 4; x < 8; x++) {
    const i = (y * GRID + x) * 4;
    tampered[i] = tampered[i + 1] = tampered[i + 2] = 255 - base[i];
  }
  assert.ok(lumaDiff(base, tampered) < MAX_DIFF);
  assert.ok(maxPatchDiff(base, tampered) > MAX_PATCH_DIFF);
  assert.equal(samePicture([base, tampered]), false);
  assert.equal(verdict([base, tampered]), 'mismatch');
});
