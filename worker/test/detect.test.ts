// The search for faces and number plates (public/detect.js): what comes before
// and after the models. The app's core/Plates.kt is tested on the same numbers.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { searchMessages } from '../src/upload.ts';

// A script of the browser, without types: not for the type check.
const { fit, foundText, mergeBoxes, readPlates, suggest, suggested, tiles } = await import(new URL('../public/detect.js', import.meta.url).href);

const near = (got: number, want: number) => assert.ok(Math.abs(got - want) < 1e-4, `${got} is not ${want}`);
const PLATES = 8400;
/** The model's answer: candidates as [cx, cy, w, h, score], in its 640 px square. */
function answer(...candidates: number[][]) {
  const values = new Float32Array(5 * PLATES);
  candidates.forEach((c, i) => c.forEach((v, k) => { values[k * PLATES + i * 100] = v; }));
  return values;
}

test('the parts of a photo cover it, and a tile fits whole in the square', () => {
  for (const [grid, count] of [[3, 10], [2, 5]]) {
    const all = tiles(2048, 1536, grid);
    assert.equal(all.length, count);
    assert.ok(Math.abs(Math.max(...all.map((t: Record<string, number>) => t.sx + t.sw)) - 2048) <= 1);
    assert.ok(Math.abs(Math.max(...all.map((t: Record<string, number>) => t.sy + t.sh)) - 1536) <= 1);
  }
  assert.deepEqual(fit({ sx: 0, sy: 0, sw: 2000, sh: 1000 }), { x: 0, y: 160, w: 640, h: 320 });
  assert.deepEqual(fit({ sx: 9, sy: 9, sw: 320, sh: 640 }), { x: 160, y: 0, w: 320, h: 640 });
});

test('reads the plates of a tile, in fractions of the photo', () => {
  // A tile on the right half: its 1000 x 500 px take the 640 x 320 in the middle.
  const t = { sx: 1000, sy: 0, sw: 1000, sh: 500 };
  const [b, ...rest] = readPlates(answer([320, 320, 64, 16, 0.9], [100, 200, 64, 16, 0.39], [10, 10, 9, 9, NaN]), t, 2000, 1000);
  assert.equal(rest.length, 0);
  near(b.x, 0.725);
  near(b.y, 0.2375);
  near(b.w, 0.05);
  near(b.h, 0.025);
  // Found in the black around the tile, or with no size: nothing of it is in the photo. Half outside: only the half inside.
  assert.deepEqual(readPlates(answer([320, 40, 64, 16, 0.9], [320, 320, 0, 16, 0.9], [320, 320, -4, 16, 0.9]), t, 2000, 1000).filter((z: { w: number }) => !(z.w > 0)), []);
  assert.equal(readPlates(answer([320, 40, 64, 16, 0.9]), t, 2000, 1000).length, 0);
  const [edge] = readPlates(answer([640, 320, 64, 16, 0.9]), t, 2000, 1000);
  near(edge.x + edge.w, 1);
  near(edge.w, 0.025);
});

test('a model that answers something else is a failure, not a photo with no plates', () => {
  assert.throws(() => readPlates(new Float32Array(7), { sx: 0, sy: 0, sw: 9, sh: 9 }, 9, 9), /7 values/);
});

test('a plate found many times, or cut by the edge of a tile, is one area with the whole of it', () => {
  const all = mergeBoxes([{ x: 0.4, y: 0.5, w: 0.1, h: 0.05 }, { x: 0.41, y: 0.5, w: 0.1, h: 0.05 }, { x: 0.45, y: 0.5, w: 0.09, h: 0.05 }, { x: 0.8, y: 0.1, w: 0.1, h: 0.05 }]);
  assert.equal(all.length, 2);
  near(all[0].x, 0.4);
  near(all[0].w, 0.14);
});

test('a new search replaces its own suggestions and nothing of the person', () => {
  const box = { x: 0.1, y: 0.1, w: 0.1, h: 0.1 };
  const mine = { x: 0.5, y: 0.5, w: 0.2, h: 0.2, on: true };
  const face = { ...box, on: false, auto: 'face' };
  const zones = [mine, face, { x: 0.8, y: 0.8, w: 0.1, h: 0.1, on: true, auto: 'plate' }];
  const found = { x: 0.2, y: 0.7, w: 0.1, h: 0.05 };
  const next = suggest(zones, 'plate', [found, { x: 0.55, y: 0.55, w: 0.1, h: 0.05 }]);
  // The second one is already hidden under an area of the person's.
  assert.deepEqual(next, [mine, face, { ...found, on: true, auto: 'plate' }]);
  assert.equal(next[0], mine);
  // What the person had already hidden is not announced as suggested.
  assert.equal(suggested(next, 'plate'), 1);
  // Turned off, an area hides nothing: what is under it is suggested.
  assert.equal(suggest([{ ...mine, on: false }], 'plate', [{ x: 0.55, y: 0.55, w: 0.1, h: 0.05 }]).length, 2);
});

test('says what was found, what failed, and always to check', () => {
  for (const lang of ['pt', 'en'] as const) {
    const { search: M } = searchMessages(lang);
    const say = (count: Record<string, number | null>) => foundText(M, count);
    assert.equal(say({ face: 1, plate: 2 }), `${M.detected.replace('{what}', `${M.one.face}${M.and}${M.many.plate.replace('{n}', '2')}`)} ${M.detectCheck}`);
    assert.equal(say({ face: 0, plate: 0 }), `${M.detectedNone} ${M.detectCheck}`);
    // Nothing about «nothing found» when half of it was not looked for.
    assert.equal(say({ face: 0, plate: null }), `${M.failed.plate} ${M.detectCheck}`);
    assert.equal(say({ face: 3, plate: null }), `${M.detected.replace('{what}', M.many.face.replace('{n}', '3'))} ${M.failed.plate} ${M.detectCheck}`);
    assert.equal(say({ plate: null }), `${M.failed.plate} ${M.detectCheck}`);
  }
});

test('the plate model is the one its notice describes, next to its licence', () => {
  const at = (name: string) => readFileSync(join(import.meta.dirname, '../public/models', name));
  const notice = at('README.txt').toString();
  assert.equal(createHash('sha256').update(at('license_plates_yolov9t_640.tflite')).digest('hex'), /SHA-256 of this file (\w+)/.exec(notice)![1]);
  assert.match(at('GPL-3.0.txt').toString(), /GNU GENERAL PUBLIC LICENSE\s+Version 3/);
  assert.ok(readFileSync(join(import.meta.dirname, '../scripts/plate-model.sh')).toString().includes(/SHA-256 (c3c1\w+)/.exec(notice)![1]));
});
