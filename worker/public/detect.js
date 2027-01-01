// The search for faces and number plates, on the upload page and, for plates,
// on the page that blurs a published photo (blur.js). It suggests the areas to
// blur, which the person then confirms, moves, adds to or turns off. Runs on
// the device with MediaPipe (Apache-2.0; the library is copied to /vendor/ at
// deploy by scripts/vendor.ts) and the two models in /models/, all fetched only
// when first used: this file, which the pages load at once, is small. The photo
// never leaves the device for this.
//
// The face model looks at a 128 px square, so a face a few metres away in a
// 2048 px photo is too small for it. The photo is read whole and then in a
// grid of overlapping tiles, and the boxes are merged. The plate model looks at
// 640 px: a smaller grid will do.
//
// The plate model is GPL-3.0, a file of its own that this code only reads
// (public/models/README.txt). MediaPipe has no task for a detector like it, and
// its ImageEmbedder is the one that hands over a model's numbers as they are:
// readPlates() makes boxes of them. That saves a second engine, and megabytes.

const FACE_MODEL = '/models/blaze_face_short_range.tflite';
const PLATE_MODEL = '/models/license_plates_yolov9t_640.tflite';
const WASM = '/vendor/mediapipe/wasm';
const MIN_FACE = 0.5;
// Below this it takes more signs and labels for plates than it finds plates.
const MIN_PLATE = 0.4;
// Each box grows by this much on every side: hair, ears, a turned head, the
// last character of a plate at an angle.
const PAD = 0.25;
const FACE_GRID = 3;
const PLATE_GRID = 2;
const OVERLAP = 0.25;
// The plate model reads a square this wide, in pixels, and answers with the
// centre, width, height and score of this many candidates, one list after the other.
const PLATE_INPUT = 640;
const PLATES = 8400;
// A search that takes longer than this, a download that hangs included, is
// over: nobody waits for it to send a photo.
const SEARCH_MS = 90_000;

// Kept for the next photo: kind → the promise of its model.
const models = { face: null, plate: null };

// After a failure, the next search tries again. One that fails late leaves
// alone the one that took its place.
function load(kind, make) {
  if (!models[kind]) {
    const mine = models[kind] = make();
    mine.catch(() => { if (models[kind] === mine) models[kind] = null; });
  }
  return models[kind];
}

const loadFaces = () => load('face', async () => {
  const { FaceDetector, FilesetResolver } = await import('/vendor/mediapipe/vision_bundle.mjs');
  const files = await FilesetResolver.forVisionTasks(WASM);
  return FaceDetector.createFromOptions(files, {
    baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'CPU' },
    runningMode: 'IMAGE',
    minDetectionConfidence: MIN_FACE,
  });
});

const loadPlates = () => load('plate', async () => {
  const { ImageEmbedder, FilesetResolver } = await import('/vendor/mediapipe/vision_bundle.mjs');
  const files = await FilesetResolver.forVisionTasks(WASM);
  return ImageEmbedder.createFromOptions(files, {
    baseOptions: { modelAssetPath: PLATE_MODEL, delegate: 'CPU' },
    runningMode: 'IMAGE',
  });
});

// Intersection over the smaller box: a face found whole and in a tile is one face.
function overlap(a, b) {
  const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return (x * y) / Math.min(a.w * a.h, b.w * b.h);
}

export function mergeBoxes(boxes) {
  const out = [];
  for (const b of [...boxes].sort((p, q) => q.w * q.h - p.w * p.h)) {
    const same = out.find((o) => overlap(o, b) > 0.4);
    if (same) {
      const x = Math.min(same.x, b.x);
      const y = Math.min(same.y, b.y);
      same.w = Math.max(same.x + same.w, b.x + b.w) - x;
      same.h = Math.max(same.y + same.h, b.y + b.h) - y;
      same.x = x;
      same.y = y;
    } else {
      out.push({ ...b });
    }
  }
  return out;
}

export function pad(b) {
  const x = Math.max(0, b.x - b.w * PAD);
  const y = Math.max(0, b.y - b.h * PAD);
  return { x, y, w: Math.min(1, b.x + b.w * (1 + PAD)) - x, h: Math.min(1, b.y + b.h * (1 + PAD)) - y };
}

// The tiles to read, as pixel rectangles of the source.
export function tiles(width, height, grid) {
  const out = [{ sx: 0, sy: 0, sw: width, sh: height }];
  const tw = width / (grid - (grid - 1) * OVERLAP);
  const th = height / (grid - (grid - 1) * OVERLAP);
  for (let i = 0; i < grid; i++) {
    for (let j = 0; j < grid; j++) {
      out.push({ sx: Math.round(i * tw * (1 - OVERLAP)), sy: Math.round(j * th * (1 - OVERLAP)), sw: Math.round(tw), sh: Math.round(th) });
    }
  }
  return out;
}

// Faces in the canvas, as fractions of it: [{ x, y, w, h }], padded.
async function findFaces(source, signal) {
  const fd = await loadFaces();
  signal.throwIfAborted();
  const { width, height } = source;
  const tile = document.createElement('canvas');
  const found = [];
  for (const t of tiles(width, height, FACE_GRID)) {
    tile.width = t.sw;
    tile.height = t.sh;
    tile.getContext('2d').drawImage(source, t.sx, t.sy, t.sw, t.sh, 0, 0, t.sw, t.sh);
    for (const d of fd.detect(tile).detections ?? []) {
      const bb = d.boundingBox;
      if (!bb || (d.categories?.[0]?.score ?? 1) < MIN_FACE) continue;
      found.push({
        x: (t.sx + bb.originX) / width,
        y: (t.sy + bb.originY) / height,
        w: bb.width / width,
        h: bb.height / height,
      });
    }
  }
  return mergeBoxes(found).map(pad);
}

// Where a tile goes in the model's square: as large as it fits, in the middle.
export function fit(t) {
  const scale = PLATE_INPUT / Math.max(t.sw, t.sh);
  const w = t.sw * scale;
  const h = t.sh * scale;
  return { x: (PLATE_INPUT - w) / 2, y: (PLATE_INPUT - h) / 2, w, h };
}

// The plates in a tile of a `width` by `height` photo, as fractions of the
// photo, from the model's numbers for it. One plate comes out many times:
// mergeBoxes() leaves one.
export function readPlates(values, t, width, height) {
  const at = fit(t);
  // Another version of the library or of the model: failed, not «no plates».
  if (values.length !== 5 * PLATES) throw new Error(`${values.length} values`);
  const found = [];
  for (let i = 0; i < PLATES; i++) {
    if (!(values[4 * PLATES + i] >= MIN_PLATE)) continue;
    const [cx, cy, w, h] = [0, 1, 2, 3].map((k) => values[k * PLATES + i]);
    const across = (v) => Math.min(1, Math.max(0, (t.sx + ((v - at.x) / at.w) * t.sw) / width));
    const down = (v) => Math.min(1, Math.max(0, (t.sy + ((v - at.y) / at.h) * t.sh) / height));
    const [x, y, right, bottom] = [across(cx - w / 2), down(cy - h / 2), across(cx + w / 2), down(cy + h / 2)];
    // Nothing of it is in the photo: it was in the black around the tile.
    if (right > x && bottom > y) found.push({ x, y, w: right - x, h: bottom - y });
  }
  return found;
}

// Plates in the canvas, as detectFaces.
async function findPlates(source, signal) {
  const model = await loadPlates();
  const { width, height } = source;
  const square = document.createElement('canvas');
  square.width = square.height = PLATE_INPUT;
  const ctx = square.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  const found = [];
  for (const t of tiles(width, height, PLATE_GRID)) {
    // Each takes a moment, longer on a phone: between two, the page answers.
    await new Promise((next) => { setTimeout(next); });
    signal.throwIfAborted();
    const at = fit(t);
    ctx.fillRect(0, 0, PLATE_INPUT, PLATE_INPUT);
    ctx.drawImage(source, t.sx, t.sy, t.sw, t.sh, at.x, at.y, at.w, at.h);
    found.push(...readPlates(model.embed(square).embeddings[0].floatEmbedding, t, width, height));
  }
  return mergeBoxes(found).map(pad);
}

async function inTime(kind, find, source) {
  const stop = new AbortController();
  let timer = 0;
  try {
    return await Promise.race([find(source, stop.signal), new Promise((_, fail) => {
      timer = setTimeout(() => {
        // The next search does not wait for what hung, which lets go of its
        // memory if it ever comes.
        stop.abort();
        models[kind]?.then((model) => model.close(), () => {});
        models[kind] = null;
        fail(new Error('timeout'));
      }, SEARCH_MS);
    })]);
  } finally {
    clearTimeout(timer);
  }
}
export const detectFaces = (source) => inTime('face', findFaces, source);
export const detectPlates = (source) => inTime('plate', findPlates, source);

// The areas with what a search for `kind` ('face' or 'plate') found. What it
// suggested before gives way; what the person marked or moved stays, and what
// is already hidden under that is not suggested again.
export function suggest(zones, kind, found) {
  const kept = zones.filter((z) => z.auto !== kind);
  const inside = (b, z) => z.on && b.x >= z.x && b.y >= z.y && b.x + b.w <= z.x + z.w && b.y + b.h <= z.y + z.h;
  return kept.concat(found.filter((b) => !kept.some((z) => inside(b, z))).map((b) => ({ ...b, on: true, auto: kind })));
}

// How many areas a search suggests, without those already hidden under one of
// the person's.
export const suggested = (zones, kind) => zones.filter((z) => z.auto === kind).length;

// What to say after a search: `count` has how many areas of each kind it suggests, null
// where the search itself failed. `M`: `search` of searchMessages in src/upload.ts.
export function foundText(M, count) {
  const kinds = Object.keys(count);
  const failed = kinds.filter((kind) => count[kind] === null);
  const what = kinds.filter((kind) => count[kind]).map((kind) => (count[kind] === 1 ? M.one : M.many)[kind].replace('{n}', String(count[kind])));
  const first = what.length ? [M.detected.replace('{what}', what.join(M.and))] : failed.length ? [] : [M.detectedNone];
  return [...first, ...failed.map((kind) => M.failed[kind]), M.detectCheck].join(' ');
}
