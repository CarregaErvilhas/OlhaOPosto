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
// The keyboard moves an area by this much, and none gets smaller than this.
const STEP = 0.01;
const MIN_ZONE = 0.02;

const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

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

const scratch = document.createElement('canvas');

// A coarse mosaic, about 8 blocks across the longer side of the area: a
// number plate ends up with roughly one block per character. Only hide() calls it.
function pixelate(ctx, base, z) {
  const W = base.width;
  const H = base.height;
  const x = Math.round(z.x * W);
  const y = Math.round(z.y * H);
  const w = Math.max(1, Math.round(z.w * W));
  const h = Math.max(1, Math.round(z.h * H));
  const block = Math.max(6, Math.round(Math.max(w, h) / 8));
  scratch.width = Math.max(1, Math.ceil(w / block));
  scratch.height = Math.max(1, Math.ceil(h / block));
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
 * by pointer or keyboard. `el` holds the elements; `M` the texts zone, zoneOn,
 * zoneOff, zoneDelete, zoneDeleteName, zonesNone, zonesCount and drawing.
 * `onChange` runs after the areas change, `onUncover` before anything hidden
 * is shown again. */
export function zoneEditor(
  { preview, zones: zonesEl, list, summary, draw, add },
  { M, onChange = () => {}, onUncover = () => {} },
) {
  /** The photo at up to SIZES[0]. */
  let base = null;
  /** Fractions of the photo: { x, y, w, h, on }. */
  let zones = [];

  // The preview is the image that gets sent: what you see is what leaves.
  function render() {
    if (!base) return;
    const ctx = preview.getContext('2d');
    ctx.drawImage(base, 0, 0);
    hide(ctx, base, zones.filter((z) => z.on));
  }

  function place(node, z) {
    node.style.left = `${z.x * 100}%`;
    node.style.top = `${z.y * 100}%`;
    node.style.width = `${z.w * 100}%`;
    node.style.height = `${z.h * 100}%`;
  }

  const button = (className, content) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = className;
    b.append(content);
    return b;
  };
  const label = (z, i) => `${fill(M.zone, { n: i + 1 })} · ${z.on ? M.zoneOn : M.zoneOff}`;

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
    zonesEl.replaceChildren(...zones.map((z, i) => {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = label(z, i);
      const b = button(`zone${z.y < 0.12 ? ' inside-top' : ''}`, tag);
      b.setAttribute('aria-pressed', String(z.on));
      b.dataset.i = String(i);
      place(b, z);
      return b;
    }));
    list.hidden = zones.length === 0;
    list.replaceChildren(...zones.map((z, i) => {
      const onOff = button('button secondary compact', label(z, i));
      onOff.setAttribute('aria-pressed', String(z.on));
      onOff.addEventListener('click', () => {
        toggle(i);
        renderZones();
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

  let drawing = false;
  let start = null;
  let ghost = null;

  zonesEl.addEventListener('click', (e) => {
    const b = e.target.closest('.zone');
    if (!b || drawing) return;
    const i = Number(b.dataset.i);
    toggle(i);
    renderZones(i);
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
    const dx = { ArrowLeft: -STEP, ArrowRight: STEP }[e.key] ?? 0;
    const dy = { ArrowUp: -STEP, ArrowDown: STEP }[e.key] ?? 0;
    if (!dx && !dy) return;
    e.preventDefault();
    if (z.on) onUncover();
    if (e.shiftKey) {
      z.w = clamp(z.w + dx, MIN_ZONE, 1 - z.x);
      z.h = clamp(z.h + dy, MIN_ZONE, 1 - z.y);
    } else {
      z.x = clamp(z.x + dx, 0, 1 - z.w);
      z.y = clamp(z.y + dy, 0, 1 - z.h);
    }
    place(b, z);
    b.classList.toggle('inside-top', z.y < 0.12);
    render();
  });

  add.addEventListener('click', () => {
    // Number-plate shaped, in the middle; move and resize it from there.
    zones.push({ x: 0.4, y: 0.44, w: 0.2, h: 0.12, on: true });
    render();
    renderZones(zones.length - 1);
  });

  function setDrawing(on) {
    drawing = on;
    draw.setAttribute('aria-pressed', String(on));
    zonesEl.classList.toggle('drawing', on);
    if (on) {
      summary.textContent = M.drawing;
      return;
    }
    count();
    ghost?.remove();
    ghost = null;
    start = null;
  }
  draw.addEventListener('click', () => setDrawing(!drawing));

  const at = (e) => {
    const r = zonesEl.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) };
  };
  const box = (a, b) => ({
    x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y), on: true,
  });

  zonesEl.addEventListener('pointerdown', (e) => {
    if (!drawing || !e.isPrimary) return;
    e.preventDefault();
    zonesEl.setPointerCapture(e.pointerId);
    start = at(e);
    ghost = document.createElement('div');
    ghost.className = 'zone ghost';
    place(ghost, box(start, start));
    zonesEl.append(ghost);
  });
  zonesEl.addEventListener('pointermove', (e) => {
    if (start && ghost) place(ghost, box(start, at(e)));
  });
  zonesEl.addEventListener('pointerup', (e) => {
    if (!start) return;
    const z = box(start, at(e));
    setDrawing(false);
    const big = z.w >= MIN_ZONE && z.h >= MIN_ZONE;
    if (big) zones.push(z);
    render();
    renderZones(big ? zones.length - 1 : -1);
  });
  zonesEl.addEventListener('pointercancel', () => setDrawing(false));

  return {
    get zones() { return zones; },
    /** Another photo, with the areas kept for it. */
    open(canvas, kept = []) {
      base = canvas;
      zones = kept;
      preview.width = base.width;
      preview.height = base.height;
      render();
      renderZones();
    },
    set(all) {
      zones = all;
      render();
      renderZones();
    },
    close() {
      base = null;
      zones = [];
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
