// The areas to blur on a photo, and the files made from it: what the upload
// page (upload.js) and the page that blurs a published photo (blur.js) share.
// The canvas the person sees is what gets sent.
import { isCleanJpeg, stripMetadata } from './jpeg.js';
import { GRID, lumaDiff } from './samepicture.js';

export const SIZES = [2048, 1024, 400];
// The first one may be what Panoramax gets, so it is compressed less.
const QUALITY = [0.92, 0.85, 0.85];
// The file only Panoramax gets, for a photo larger than SIZES[0]: its longest
// side, the largest file the server takes (src/photos.ts), and the qualities
// tried until it fits.
const LARGE_SIDE = 4096;
const LARGE_BYTES = 6_000_000;
const LARGE_QUALITY = [0.92, 0.85, 0.75];
// On a connection slower than this allows, the photo goes without it.
const LARGE_TIMEOUT_MS = 60_000;
// Mean difference (0–255) from the preview above which it came out wrong.
const LARGE_DIFF = 8;
// With the whole photo in view, the keyboard moves an area by this much and
// none gets smaller than this. Both shrink as the photo is enlarged, so they
// stay the same size on the screen.
const STEP = 0.01;
const MIN_ZONE = 0.02;
// But no area is smaller than one block of the mosaic, in pixels of the photo,
// and no block is smaller than this: with finer ones, small areas side by side
// would leave the text readable.
const MIN_BLOCK = 8;
// How far the photo enlarges: until each of its pixels takes this many on the
// screen. Further in there is nothing more to see, nor to aim at.
const MAX_SCALE = 2;
const MIN_MAX_ZOOM = 4;
// What the buttons go through.
const ZOOMS = [1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24];
// Less than this after a pinch is the whole photo, not a photo that no longer
// lets the page scroll.
const NEARLY_WHOLE = 1.1;
// A finger or the mouse moved this far is dragging, not pressing an area.
const SLOP = 6;
// Room a label needs beside its area, and kept around an area brought into view.
const LABEL_PX = 28;
// The same with the handles of the chosen area in between.
const LABEL_OVER_HANDLES_PX = 46;
// A finger still on an area for this long picks it up. Before that it is a
// press, or a swipe that scrolls the page or moves the photo.
const HOLD_MS = 350;
const CORNERS = ['nw', 'ne', 'sw', 'se'];

const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ---- The view: how large the photo is shown. Never what is sent. ----
// Pure, one axis at a time. `zoom`: 1 is the whole photo.

/** The most a photo `px` wide enlarges when the whole of it takes `shown`. */
export const maxZoom = (px, shown) => (shown > 0 ? Math.max(MIN_MAX_ZOOM, (MAX_SCALE * px) / shown) : 1);

/** Where the buttons go from here: `way` is 1 to enlarge, -1 to reduce. */
export function nextZoom(zoom, way, max) {
  const steps = [...ZOOMS.filter((z) => z < max), max];
  const near = 0.01;
  return (way > 0 ? steps.find((z) => z > zoom + near) : steps.findLast((z) => z < zoom - near)) ?? (way > 0 ? max : 1);
}

/** The smallest side of an area, as a fraction of a side of `px` pixels. */
export const minZone = (zoom, px) => Math.max(MIN_ZONE / zoom, Math.min(MIN_ZONE, MIN_BLOCK / px));

/** How much an arrow key moves an area. */
export const stepAt = (zoom) => STEP / zoom;

/** The scroll that leaves the point `at` (a fraction of the photo) `hold`
 * pixels from the edge of a view `view` long, with the photo `size` long. */
export const scrollFor = (at, hold, size, view) => clamp(at * size - hold, 0, Math.max(0, size - view));

/** The least scroll that shows from `from` to `to`, with some room around; the
 * middle of what does not fit. */
export function scrollToShow(scroll, view, from, to, room = LABEL_PX) {
  if (to - from + 2 * room > view) return Math.max(0, (from + to - view) / 2);
  return Math.max(0, clamp(scroll, to + room - view, from - room));
}

/** A new area in the middle of what is in view (`mid`, fractions of the photo):
 * number-plate shaped and, on the screen, the same size at any zoom. */
export function newZone(mid, zoom, { width, height }) {
  const w = Math.max(0.2 / zoom, minZone(zoom, width));
  const h = Math.max(0.12 / zoom, minZone(zoom, height));
  return { x: clamp(mid.x - w / 2, 0, 1 - w), y: clamp(mid.y - h / 2, 0, 1 - h), w, h, on: true };
}

/** An area dragged by `by`, whole and inside the photo. */
export const movedBy = (z, by) => ({ x: clamp(z.x + by.x, 0, 1 - z.w), y: clamp(z.y + by.y, 0, 1 - z.h), w: z.w, h: z.h });

/** An area with one corner ('nw', 'ne', 'sw', 'se') dragged by `by`; the
 * opposite one stays. Never under `least`, unless it already was. */
export function resizedBy(z, corner, by, least) {
  const side = (from, size, d, min, near) => {
    const m = Math.min(size, min);
    if (!near) return [from, clamp(size + d, m, 1 - from)];
    const start = clamp(from + d, 0, from + size - m);
    return [start, from + size - start];
  };
  const [x, w] = side(z.x, z.w, by.x, least.w, corner.includes('w'));
  const [y, h] = side(z.y, z.h, by.y, least.h, corner.includes('n'));
  return { x, y, w, h };
}

// ---- Files ----

/** An opened photo on a new canvas, no larger than `px`. A transparent PNG
 * gets a white background. Lets go of the photo. */
export function drawn(image, px) {
  const scale = Math.min(1, px / Math.max(image.width, image.height));
  const c = document.createElement('canvas');
  c.width = Math.round(image.width * scale);
  c.height = Math.round(image.height * scale);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, c.width, c.height);
  image.close?.();
  return c;
}

function scaled(src, px) {
  const scale = Math.min(1, px / Math.max(src.width, src.height));
  if (scale === 1) return src;
  const c = document.createElement('canvas');
  c.width = Math.round(src.width * scale);
  c.height = Math.round(src.height * scale);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

const toBlob = (c, quality) => new Promise((ok, fail) => {
  c.toBlob((b) => (b ? ok(b) : fail(new Error('encode'))), 'image/jpeg', quality);
});

// Canvas output carries no EXIF; strip anyway, then check, so a browser that
// adds a segment never gets one past this point.
async function cleanJpeg(c, quality) {
  const clean = stripMetadata(new Uint8Array(await (await toBlob(c, quality)).arrayBuffer()));
  if (!clean || !isCleanJpeg(clean)) throw new Error('metadata');
  return new Blob([clean], { type: 'image/jpeg' });
}

/** The three sizes of `shot`, largest first: [{ px, w, h, blob }]. */
export async function encodeSizes(shot, onSize = () => {}) {
  const out = [];
  for (let i = 0; i < SIZES.length; i++) {
    const c = scaled(shot, SIZES[i]);
    out.push({ px: SIZES[i], w: c.width, h: c.height, blob: await cleanJpeg(c, QUALITY[i]) });
    onSize(i);
  }
  return out;
}

let scratch = null;

/** The pixels of a `W` by `H` photo an area covers: outwards, so that none it
 * touches is left out. */
export function pixelBox(z, W, H) {
  // Not a whole pixel more for an error in the last decimals.
  const tiny = 1e-6;
  const x = clamp(Math.floor(z.x * W + tiny), 0, W - 1);
  const y = clamp(Math.floor(z.y * H + tiny), 0, H - 1);
  return {
    x, y, w: clamp(Math.ceil((z.x + z.w) * W - tiny) - x, 1, W - x), h: clamp(Math.ceil((z.y + z.h) * H - tiny) - y, 1, H - y),
  };
}

/** How many blocks the mosaic of an area of `w` by `h` pixels has: 8 across
 * its longer side, or fewer when it is small. */
export function blocks(w, h) {
  const block = Math.max(MIN_BLOCK, Math.max(w, h) / 8);
  const fit = (side) => Math.max(1, Math.floor(side / block + 1e-6));
  return { across: fit(w), down: fit(h) };
}

// A coarse mosaic: a number plate ends up with roughly one block per
// character. Only hide() calls it.
function pixelate(ctx, base, z) {
  const W = base.width;
  const H = base.height;
  const { x, y, w, h } = pixelBox(z, W, H);
  const { across, down } = blocks(w, h);
  scratch ??= document.createElement('canvas');
  scratch.width = across;
  scratch.height = down;
  const s = scratch.getContext('2d');
  s.imageSmoothingQuality = 'high';
  s.drawImage(base, x, y, w, h, 0, 0, scratch.width, scratch.height);
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  // Outwards, so rounding never leaves an edge of the area uncovered.
  const kx = ctx.canvas.width / W;
  const ky = ctx.canvas.height / H;
  const left = Math.floor(x * kx);
  const top = Math.floor(y * ky);
  ctx.drawImage(scratch, 0, 0, scratch.width, scratch.height, left, top, Math.ceil((x + w) * kx) - left, Math.ceil((y + h) * ky) - top);
  ctx.restore();
}

/** Hides the `areas` on `ctx`, the photo `base` at its size or larger: the same
 * blocks on both, so the larger file hides exactly what the preview hides. Each
 * area is made from the photo with the ones before it already hidden, never
 * from the photo as it was: where two overlap, neither brings back what the
 * other hid, whatever their shape and order. */
export function hide(ctx, base, areas) {
  if (!areas.length) return;
  const soFar = document.createElement('canvas');
  soFar.width = base.width;
  soFar.height = base.height;
  const own = soFar.getContext('2d');
  own.drawImage(base, 0, 0);
  for (const z of areas) {
    pixelate(ctx, soFar, z);
    pixelate(own, soFar, z);
  }
  // Safari frees a canvas's memory late unless it is emptied.
  soFar.width = soFar.height = 0;
}

const gridOf = (c) => {
  const g = document.createElement('canvas');
  g.width = g.height = GRID;
  const ctx = g.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(c, 0, 0, GRID, GRID);
  return ctx.getImageData(0, 0, GRID, GRID).data;
};

/** The photo at up to LARGE_SIDE, for Panoramax, with the areas `hidden` as in
 * `shot`. `openImage` opens it again only now, and it is let go of right
 * after: a phone may not have the memory to keep it around while the person
 * works. Null when the person is saving data or the device cannot make it:
 * Panoramax then gets the 2048 px one. */
export async function makeLarge(openImage, { base, shot, hidden }) {
  if (navigator.connection?.saveData) return null;
  let c = null;
  try {
    c = drawn(await openImage(), LARGE_SIDE);
    const ctx = c.getContext('2d');
    hide(ctx, base, hidden);
    // Out of memory, a canvas can come out blank without an error.
    if (lumaDiff(gridOf(c), gridOf(shot)) > LARGE_DIFF) return null;
    for (const quality of LARGE_QUALITY) {
      const blob = await cleanJpeg(c, quality);
      if (blob.size <= LARGE_BYTES) return { px: Math.max(c.width, c.height), w: c.width, h: c.height, blob };
    }
    return null;
  } catch {
    return null;
  } finally {
    // Safari frees a canvas's memory late unless it is emptied.
    if (c) c.width = c.height = 0;
  }
}

/** Sends the large file, on its own and before the photo. The token that names
 * it, or null: the photo then goes without it. */
export async function sendLarge(large, refused = () => {}) {
  const r = await fetch('/api/v1/photos/large', {
    method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: large.blob, signal: AbortSignal.timeout(LARGE_TIMEOUT_MS),
  }).catch(() => null);
  if (!r?.ok) {
    refused(r?.status ?? 0);
    return null;
  }
  return (await r.json().catch(() => null))?.large ?? null;
}

// ---- The editor ----

/** The areas over the photo and in a list, drawn, moved and turned on or off
 * by pointer or keyboard, and the photo enlarged to mark the small ones. `el`
 * holds the elements (`stage` and `zoom` come from zoneStage in src/upload.ts);
 * `M` the texts zone, zoneFace, zonePlate, zoneOn, zoneOff, zoneDelete, zoneDeleteName, zonesNone,
 * zonesCount, drawing, zoomLevel, zoomSay and zoomWhole. `onChange` runs after
 * the areas change, never for the zoom, `onUncover` before anything hidden is
 * shown again. */
export function zoneEditor(
  { stage, zoom: zoomEl, preview, zones: zonesEl, list, summary, draw, add },
  { M, onChange = () => {}, onUncover = () => {} },
) {
  const frame = stage.querySelector('.stage-frame');
  const [zoomOut, zoomIn, zoomFit] = ['out', 'in', 'fit'].map((k) => zoomEl.querySelector(`[data-zoom="${k}"]`));
  const level = zoomEl.querySelector('.zoom-level');
  const levelSaid = zoomEl.querySelector('[role="status"]');

  /** The photo at up to SIZES[0]. */
  let base = null;
  /** Fractions of the photo: { x, y, w, h, on, auto }. `auto` is what a search
   * took it for, 'face' or 'plate' (detect.js), until the person moves it. */
  let zones = [];
  /** 1: the whole photo. */
  let zoom = 1;
  /** The area with handles, which a finger drags at once: the last one drawn,
   * added, pressed or focused. */
  let chosen = null;
  const handles = CORNERS.map((corner) => {
    const node = document.createElement('div');
    node.className = `zone-handle ${corner}`;
    node.dataset.corner = corner;
    return node;
  });

  // The preview is the image that gets sent: what you see is what leaves.
  function render() {
    if (!base) return;
    const ctx = preview.getContext('2d');
    ctx.drawImage(base, 0, 0);
    hide(ctx, base, zones.filter((z) => z.on));
  }

  /** The size of the whole photo on the screen, at this zoom. */
  function shown() {
    const r = stage.getBoundingClientRect();
    return { w: r.width * zoom, h: r.height * zoom };
  }

  function place(node, z, size = shown()) {
    node.style.left = `${z.x * 100}%`;
    node.style.top = `${z.y * 100}%`;
    node.style.width = `${z.w * 100}%`;
    node.style.height = `${z.h * 100}%`;
    // The label goes above the area, or below it: inside, it would hide a
    // number plate, so only when there is no room for it anywhere else.
    const room = z === chosen ? LABEL_OVER_HANDLES_PX : LABEL_PX;
    const above = z.y * size.h >= room;
    const below = !above && (1 - z.y - z.h) * size.h >= room;
    node.classList.toggle('tag-below', below);
    node.classList.toggle('tag-inside', !above && !below);
    node.classList.toggle('tag-end', z.x + z.w / 2 > 0.5);
    node.classList.toggle('chosen', z === chosen);
    if (z === chosen) placeHandles();
  }

  // Outside the corners, so they never cover a small number plate; only as far
  // in as the edge of the photo makes them.
  function placeHandles() {
    for (const node of handles) {
      const { corner } = node.dataset;
      const { x, y, w, h } = chosen;
      node.style.left = corner.includes('w') ? `max(0px, ${x * 100}% - var(--handle))` : `min(100% - var(--handle), ${(x + w) * 100}%)`;
      node.style.top = corner.includes('n') ? `max(0px, ${y * 100}% - var(--handle))` : `min(100% - var(--handle), ${(y + h) * 100}%)`;
    }
  }

  const nodeOf = (z) => zonesEl.children[zones.indexOf(z)];
  function choose(z) {
    if (z === chosen) return;
    const was = chosen;
    chosen = z;
    const size = shown();
    for (const one of [was, z]) if (one && nodeOf(one)) place(nodeOf(one), one, size);
    if (z) zonesEl.append(...handles);
    else for (const node of handles) node.remove();
  }

  const button = (className, content) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = className;
    b.append(content);
    return b;
  };
  const label = (z, i) => `${fill({ face: M.zoneFace, plate: M.zonePlate }[z.auto] ?? M.zone, { n: i + 1 })} · ${z.on ? M.zoneOn : M.zoneOff}`;
  /** An area the person moves is theirs: another search leaves it alone. */
  function setAuto(z, auto) {
    if (z.auto === auto) return;
    z.auto = auto;
    const i = zones.indexOf(z);
    zonesEl.children[i]?.classList.toggle('auto', Boolean(auto));
    for (const node of [zonesEl.children[i]?.querySelector('.tag'), list.children[i]?.querySelector('button')]) if (node) node.textContent = label(z, i);
  }

  function toggle(i) {
    zones[i].on = !zones[i].on;
    if (!zones[i].on) onUncover();
    render();
  }
  function remove(i) {
    if (zones[i].on) onUncover();
    zones.splice(i, 1);
    render();
  }

  function renderZones(focus = -1) {
    if (!zones.includes(chosen)) chosen = null;
    const size = shown();
    zonesEl.replaceChildren(...zones.map((z, i) => {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = label(z, i);
      const b = button(z.auto ? 'zone auto' : 'zone', tag);
      b.setAttribute('aria-pressed', String(z.on));
      b.dataset.i = String(i);
      place(b, z, size);
      return b;
    }));
    // Faces found while an area is being drawn do not take it away.
    if (chosen) zonesEl.append(...handles);
    if (stroke) zonesEl.append(stroke.ghost);
    list.hidden = zones.length === 0;
    list.replaceChildren(...zones.map((z, i) => {
      const onOff = button('button secondary compact', label(z, i));
      onOff.setAttribute('aria-pressed', String(z.on));
      onOff.addEventListener('click', () => {
        toggle(i);
        renderZones();
        reveal(zones[i]);
        list.children[i]?.querySelector('button')?.focus();
      });
      const del = button('button danger-ghost compact', M.zoneDelete);
      del.setAttribute('aria-label', fill(M.zoneDeleteName, { n: i + 1 }));
      del.addEventListener('click', () => {
        remove(i);
        renderZones();
        if (zones.length) list.children[Math.min(i, zones.length - 1)]?.querySelector('button')?.focus();
        else add.focus();
      });
      const li = document.createElement('li');
      li.className = 'zone-chip';
      li.append(onOff, del);
      return li;
    }));
    count();
    onChange();
    if (focus >= 0) zonesEl.children[Math.min(focus, zones.length - 1)]?.focus();
  }

  function count() {
    const on = zones.filter((z) => z.on).length;
    summary.textContent = zones.length === 0 ? M.zonesNone : fill(M.zonesCount, { on, all: zones.length });
  }

  // ---- Zoom ----
  // The photo and the areas grow together inside a frame that scrolls: the
  // areas stay fractions of the photo, and their borders and labels keep
  // their size.

  /** The middle of the frame, in pixels from its corner. */
  const middle = () => ({ x: frame.clientWidth / 2, y: frame.clientHeight / 2 });
  /** The scroll asked for last. The browser rounds it, and over the many small
   * steps of a wheel or a trackpad the photo would drift away. */
  let asked = { left: 0, top: 0 };
  const exact = (is, was) => (Math.abs(is - was) < 1 ? was : is);
  /** The point of the photo at a place in the frame. */
  function pointAt(hold) {
    const size = shown();
    if (!size.w || !size.h) return { x: 0.5, y: 0.5 };
    return { x: (exact(frame.scrollLeft, asked.left) + hold.x) / size.w, y: (exact(frame.scrollTop, asked.top) + hold.y) / size.h };
  }
  /** What is in the middle of the frame, kept when the page changes size. */
  let seen = { x: 0.5, y: 0.5 };
  const centre = () => (zoom > 1 ? pointAt(middle()) : { x: 0.5, y: 0.5 });
  const limit = () => (base ? maxZoom(base.width, stage.getBoundingClientRect().width) : 1);

  let sayTimer = 0;
  function sayZoom() {
    const n = zoom.toLocaleString(document.documentElement.lang || 'pt-PT', { maximumFractionDigits: 1 });
    level.textContent = fill(M.zoomLevel, { n });
    zoomOut.setAttribute('aria-disabled', String(zoom <= 1));
    zoomFit.setAttribute('aria-disabled', String(zoom <= 1));
    zoomIn.setAttribute('aria-disabled', String(zoom >= limit()));
    // Once it stops: a pinch goes through many.
    clearTimeout(sayTimer);
    const text = zoom > 1 ? fill(M.zoomSay, { n }) : M.zoomWhole;
    sayTimer = setTimeout(() => { if (levelSaid.textContent !== text) levelSaid.textContent = text; }, 400);
  }

  /** Enlarges or reduces, with the point `at` of the photo `hold` pixels from
   * the corner of the frame. */
  function zoomTo(next, hold = middle(), at = pointAt(hold)) {
    zoom = clamp(next, 1, limit());
    const focused = document.activeElement === frame;
    stage.classList.toggle('zoomed', zoom > 1);
    stage.style.setProperty('--zoom', String(zoom));
    if (zoom > 1) frame.tabIndex = 0;
    else {
      frame.removeAttribute('tabindex');
      if (focused) zoomIn.focus();
    }
    const size = shown();
    asked = { left: scrollFor(at.x, hold.x, size.w, frame.clientWidth), top: scrollFor(at.y, hold.y, size.h, frame.clientHeight) };
    frame.scrollLeft = asked.left;
    frame.scrollTop = asked.top;
    seen = centre();
    [...zonesEl.children].forEach((node, i) => { if (zones[i]) place(node, zones[i], size); });
    sayZoom();
  }

  /** Scrolls the frame, never the page, until an area is in view. */
  function reveal(z) {
    if (!z || zoom <= 1) return;
    const { w, h } = shown();
    frame.scrollLeft = scrollToShow(frame.scrollLeft, frame.clientWidth, z.x * w, (z.x + z.w) * w);
    frame.scrollTop = scrollToShow(frame.scrollTop, frame.clientHeight, z.y * h, (z.y + z.h) * h);
  }

  for (const [b, go] of [
    [zoomOut, () => nextZoom(zoom, -1, limit())], [zoomIn, () => nextZoom(zoom, 1, limit())], [zoomFit, () => 1],
  ]) {
    b.addEventListener('click', () => { if (b.getAttribute('aria-disabled') !== 'true') zoomTo(go()); });
  }

  // Hidden while the photo is sent, it has no size: if that fails, the person
  // comes back to the same view.
  let away = false;
  const sized = () => stage.getBoundingClientRect().width > 0;
  frame.addEventListener('scroll', () => { if (!away && sized()) seen = centre(); });
  new ResizeObserver(() => {
    away = !sized();
    if (base && !away) zoomTo(zoom, middle(), seen);
  }).observe(stage);

  const inFrame = (p) => {
    const r = frame.getBoundingClientRect();
    return { x: p.x - r.left, y: p.y - r.top };
  };

  // Only with Ctrl or Cmd, which is also what a pinch on a trackpad sends:
  // the wheel alone scrolls.
  frame.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const px = e.deltaY * (e.deltaMode ? 16 : 1);
    zoomTo(zoom * Math.exp(-clamp(px, -40, 40) / 100), inFrame({ x: e.clientX, y: e.clientY }));
  }, { passive: false });

  frame.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const next = { '+': () => nextZoom(zoom, 1, limit()), '=': () => nextZoom(zoom, 1, limit()), '-': () => nextZoom(zoom, -1, limit()), 0: () => 1 }[e.key];
    if (!next) return;
    e.preventDefault();
    const z = zones[Number(e.target.closest('.zone')?.dataset.i ?? -1)];
    if (!z) return zoomTo(next());
    // Around the area the person is on.
    const at = { x: z.x + z.w / 2, y: z.y + z.h / 2 };
    const { w, h } = shown();
    zoomTo(next(), { x: at.x * w - frame.scrollLeft, y: at.y * h - frame.scrollTop }, at);
    reveal(z);
  });

  // ---- Areas: press, keys, new ones ----

  let drawing = false;
  /** The area being drawn: { from, ghost }. */
  let stroke = null;
  /** The pointer that is down moved the photo: letting go presses nothing. */
  let moved = false;

  zonesEl.addEventListener('click', (e) => {
    const b = e.target.closest('.zone');
    if (!b || drawing || moved) return;
    const i = Number(b.dataset.i);
    toggle(i);
    renderZones(i);
  });

  zonesEl.addEventListener('focusin', (e) => {
    const b = e.target.closest('.zone');
    if (b) choose(zones[Number(b.dataset.i)]);
  });

  zonesEl.addEventListener('keydown', (e) => {
    const b = e.target.closest('.zone');
    if (!b) return;
    const i = Number(b.dataset.i);
    const z = zones[i];
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      remove(i);
      renderZones(zones.length ? i : -1);
      if (!zones.length) add.focus();
      return;
    }
    const step = stepAt(zoom);
    const dx = { ArrowLeft: -step, ArrowRight: step }[e.key] ?? 0;
    const dy = { ArrowUp: -step, ArrowDown: step }[e.key] ?? 0;
    if (!dx && !dy) return;
    e.preventDefault();
    if (z.on) onUncover();
    setAuto(z, undefined);
    if (e.shiftKey) {
      // One marked closer in may already be smaller than the least for this zoom.
      z.w = clamp(z.w + dx, Math.min(z.w, minZone(zoom, base.width)), 1 - z.x);
      z.h = clamp(z.h + dy, Math.min(z.h, minZone(zoom, base.height)), 1 - z.y);
    } else {
      z.x = clamp(z.x + dx, 0, 1 - z.w);
      z.y = clamp(z.y + dy, 0, 1 - z.h);
    }
    place(b, z);
    reveal(z);
    render();
    onChange();
  });

  add.addEventListener('click', () => {
    // Move and resize it from there.
    chosen = newZone(centre(), zoom, base);
    zones.push(chosen);
    render();
    renderZones(zones.length - 1);
  });

  function dropStroke() {
    stroke?.ghost.remove();
    stroke = null;
  }
  function setDrawing(on) {
    drawing = on;
    draw.setAttribute('aria-pressed', String(on));
    zonesEl.classList.toggle('drawing', on);
    if (on) {
      summary.textContent = M.drawing;
      return;
    }
    count();
    dropStroke();
  }
  draw.addEventListener('click', () => setDrawing(!drawing));

  // ---- Pointers ----
  // One draws, drags an area or moves an enlarged photo; two move and enlarge it, also while
  // drawing. With the whole photo in view one finger is left to the browser,
  // which scrolls the page (touch-action in site.css).

  /** Those down on the photo, two at most: id → { x, y }. */
  const down = new Map();
  /** One moving the photo: where it was, and the scroll then. Not step by
   * step: a browser rounds the scroll, and the photo would fall behind. */
  let pan = null;
  const panFrom = (p) => ({ x: p.x, y: p.y, left: frame.scrollLeft, top: frame.scrollTop });
  /** One dragging an area: { z, was, from, corner }, `was` being the area as it
   * was and `corner` the handle, if it is one. `going` once it has moved. */
  let edit = null;
  /** A finger on an area that is not the chosen one. */
  let hold = 0;
  /** The area under the pointer that is down. */
  let pressed = null;
  /** Two: the zoom and the distance they started with, and the point of the
   * photo between them. */
  let pinch = null;

  // Nothing is marked outside what is in view.
  const at = (e) => {
    const r = zonesEl.getBoundingClientRect();
    const f = frame.getBoundingClientRect();
    return {
      x: clamp((clamp(e.clientX, f.left, f.left + frame.clientWidth) - r.left) / r.width, 0, 1),
      y: clamp((clamp(e.clientY, f.top, f.top + frame.clientHeight) - r.top) / r.height, 0, 1),
    };
  };
  // For a drag, which only needs how far it went: a handle sits outside its
  // area, so the pointer leaves the photo before the area gets to the edge.
  const anywhere = (e) => {
    const r = zonesEl.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };
  const box = (a, b) => ({
    x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y), on: true,
  });
  const between = () => {
    const [a, b] = down.values();
    return { mid: inFrame({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }), apart: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
  };
  // Once a frame is enough, however many times the finger moves in it.
  let painting = 0;
  const paint = () => { painting ||= requestAnimationFrame(() => { painting = 0; render(); }); };

  function drag(e) {
    const { z, was, corner } = edit;
    if (!edit.going) {
      // A press may shake. The handles have no press to tell apart.
      const [dx, dy] = [e.clientX - edit.x, e.clientY - edit.y];
      const far = Math.hypot(dx, dy);
      if (!corner && far < SLOP) return;
      edit.going = true;
      moved = true;
      choose(z);
      // From there on, so the area does not jump.
      if (!corner) edit.from = anywhere({ clientX: edit.x + (dx * SLOP) / far, clientY: edit.y + (dy * SLOP) / far });
      if (z.on) onUncover();
      setAuto(z, undefined);
      frame.setPointerCapture(e.pointerId);
    }
    const p = anywhere(e);
    const by = { x: p.x - edit.from.x, y: p.y - edit.from.y };
    Object.assign(z, corner
      ? resizedBy(was, corner, by, { w: minZone(zoom, base.width), h: minZone(zoom, base.height) })
      : movedBy(was, by));
    if (nodeOf(z)) place(nodeOf(z), z);
    paint();
  }
  /** Back where it was: a second finger, or the browser, took over. */
  function dropEdit() {
    clearTimeout(hold);
    if (edit?.going) {
      setAuto(edit.z, edit.was.auto);
      Object.assign(edit.z, edit.was);
      if (nodeOf(edit.z)) place(nodeOf(edit.z), edit.z);
      render();
    }
    edit = null;
  }

  function letGo() {
    down.clear();
    pressed = null;
    pan = pinch = null;
    dropStroke();
    dropEdit();
  }

  frame.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !base) return;
    // The first one down: whatever was left from before is over.
    if (e.isPrimary) {
      letGo();
      moved = false;
    } else if (!down.size || down.size > 1) return;
    down.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (down.size === 2) {
      // The area the first one had started was not one.
      dropStroke();
      dropEdit();
      pan = null;
      moved = true;
      const { mid, apart } = between();
      pinch = { zoom, apart, at: pointAt(mid) };
      for (const id of down.keys()) frame.setPointerCapture(id);
    } else if (drawing) {
      e.preventDefault();
      frame.setPointerCapture(e.pointerId);
      const ghost = document.createElement('div');
      ghost.className = 'zone ghost';
      stroke = { from: at(e), ghost };
      place(ghost, box(stroke.from, stroke.from));
      zonesEl.append(ghost);
    } else {
      const corner = e.target.dataset?.corner;
      const z = corner ? chosen : zones[Number(e.target.closest('.zone')?.dataset.i ?? -1)];
      pressed = z ?? null;
      const pick = () => { edit = { z, corner, was: { ...z }, from: anywhere(e), x: e.clientX, y: e.clientY }; };
      if (z && (corner || z === chosen || e.pointerType === 'mouse')) return pick();
      pan = panFrom({ x: e.clientX, y: e.clientY });
      if (!z) return;
      // A swipe that starts on an area must not move it, and show what it
      // hides: a finger picks up another one by staying still on it.
      hold = setTimeout(() => {
        pan = null;
        moved = true;
        choose(z);
        pick();
      }, HOLD_MS);
    }
  });

  frame.addEventListener('pointermove', (e) => {
    if (!down.has(e.pointerId)) return;
    down.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch) {
      const { mid, apart } = between();
      zoomTo((pinch.zoom * apart) / pinch.apart, mid, pinch.at);
    } else if (stroke) {
      place(stroke.ghost, box(stroke.from, at(e)));
    } else if (edit) {
      drag(e);
    } else if (pan) {
      const still = Math.hypot(e.clientX - pan.x, e.clientY - pan.y) < SLOP;
      if (!still) clearTimeout(hold);
      if (zoom <= 1) return;
      if (!moved) {
        if (still) return;
        // From here on it is ours, and no area gets the click.
        moved = true;
        frame.setPointerCapture(e.pointerId);
      }
      frame.scrollLeft = pan.left + pan.x - e.clientX;
      frame.scrollTop = pan.top + pan.y - e.clientY;
    }
  });

  function lift(e) {
    if (!down.delete(e.pointerId)) return false;
    pressed = null;
    clearTimeout(hold);
    if (pinch) {
      pinch = null;
      if (zoom < NEARLY_WHOLE) zoomTo(1);
      // The one still down goes on moving the photo, never drawing.
      pan = down.size ? panFrom([...down.values()][0]) : null;
    } else {
      pan = null;
    }
    // After the click this one may still send.
    if (!down.size) setTimeout(() => { if (!down.size) moved = false; });
    return true;
  }
  frame.addEventListener('pointerup', (e) => {
    if (!lift(e)) return;
    if (edit) {
      const { going } = edit;
      edit = null;
      if (going) {
        render();
        onChange();
      }
      return;
    }
    // A press on the photo itself puts the handles away.
    if (!moved && !drawing && !e.target.closest('.zone')) choose(null);
    if (!stroke) return;
    const z = box(stroke.from, at(e));
    setDrawing(false);
    const big = z.w >= minZone(zoom, base.width) && z.h >= minZone(zoom, base.height);
    if (big) {
      zones.push(z);
      chosen = z;
    }
    render();
    renderZones(big ? zones.length - 1 : -1);
  });
  frame.addEventListener('pointercancel', (e) => {
    if (!lift(e)) return;
    dropEdit();
    if (stroke) setDrawing(false);
  });
  // Nor does staying still on an area open the browser's menu.
  frame.addEventListener('contextmenu', (e) => { if (down.size) e.preventDefault(); });

  // Two fingers are never the browser's, and it does not take back the one
  // left after them.
  frame.addEventListener('touchstart', (e) => { if (down.size > 1 && e.cancelable) e.preventDefault(); }, { passive: false });
  frame.addEventListener('touchmove', (e) => { if (moved && e.cancelable) e.preventDefault(); }, { passive: false });
  // And the end of a drag is not a press.
  frame.addEventListener('touchend', (e) => { if (moved && e.cancelable) e.preventDefault(); }, { passive: false });

  return {
    get zones() { return zones; },
    /** Another photo, whole, with the areas kept for it. */
    open(canvas, kept = []) {
      letGo();
      base = canvas;
      zones = kept;
      chosen = null;
      preview.width = base.width;
      preview.height = base.height;
      stage.style.setProperty('--w', String(base.width));
      stage.style.setProperty('--h', String(base.height));
      zoomTo(1);
      render();
      renderZones();
    },
    /** Other areas, from a search. A suggestion the person has a finger on
     * stays, instead of the new one in its place: it may be about to move. */
    set(all) {
      const held = zones.includes(pressed) && !all.includes(pressed) ? pressed : null;
      const same = (z) => z.auto === held.auto && z.x < held.x + held.w && held.x < z.x + z.w && z.y < held.y + held.h && held.y < z.y + z.h;
      zones = held ? [held, ...all.filter((z) => !same(z))] : all;
      render();
      renderZones();
    },
    close() {
      letGo();
      zoomTo(1);
      base = null;
      zones = [];
      chosen = null;
      setDrawing(false);
      zonesEl.replaceChildren();
      list.replaceChildren();
      list.hidden = true;
    },
    /** A copy of the photo as shown, and of the areas hidden in it: they stay
     * editable while it encodes. */
    shot() {
      render();
      const c = document.createElement('canvas');
      c.width = preview.width;
      c.height = preview.height;
      c.getContext('2d').drawImage(preview, 0, 0);
      return { shot: c, hidden: zones.filter((z) => z.on).map((z) => ({ ...z })) };
    },
  };
}
