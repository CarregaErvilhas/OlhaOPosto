// The editor of the areas to blur (public/zones.js): the arithmetic of the zoom,
// and that it only changes the view. The page's elements and canvases are
// stand-ins that keep what the editor does to them.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { uploadPage, zoneStage } from '../src/upload.ts';
import { uploadMsg } from './uploadmsg.ts';

// A script of the browser, without types: not for the type check.
const {
  blocks, maxZoom, minZone, movedBy, newZone, nextZoom, pixelBox, resizedBy, scrollFor, scrollToShow, stepAt, zoneEditor,
} = await import(new URL('../public/zones.js', import.meta.url).href);

const near = (a: number, b: number, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);

test('zoom: goes as far as the pixels of the photo help, more on a phone', () => {
  near(maxZoom(2048, 1024), 4);
  near(maxZoom(2048, 300), (2 * 2048) / 300);
  // A small photo still enlarges.
  assert.equal(maxZoom(400, 400), 4);
  // Not on the screen yet.
  assert.equal(maxZoom(2048, 0), 1);
});

test('zoom: the buttons go up to the limit, back to the whole photo, and never past either', () => {
  const max = 7.3;
  const up = [1];
  while (up.at(-1)! < max) up.push(nextZoom(up.at(-1)!, 1, max));
  assert.deepEqual(up, [1, 1.5, 2, 3, 4, 6, 7.3]);
  assert.equal(nextZoom(max, 1, max), max);
  const back = [max];
  while (back.at(-1)! > 1) back.push(nextZoom(back.at(-1)!, -1, max));
  assert.deepEqual(back, [7.3, 6, 4, 3, 2, 1.5, 1]);
  assert.equal(nextZoom(1, -1, max), 1);
  // From wherever a pinch stopped.
  assert.equal(nextZoom(2.6, 1, max), 3);
  assert.equal(nextZoom(2.6, -1, max), 2);
  // Or a small step of the wheel, next to either limit.
  assert.equal(nextZoom(1.005, -1, max), 1);
  assert.equal(nextZoom(max - 0.005, 1, max), max);
});

test('zoom: the point of interest stays where it was', () => {
  const view = 300;
  for (const [at, hold] of [[0.5, 150], [0.31, 93], [0.8, 240]] as const) {
    let scroll = 0;
    for (const zoom of [1, 1.5, 4, 9]) {
      scroll = scrollFor(at, hold, view * zoom, view);
      near(at * view * zoom - scroll, hold);
    }
  }
  // At the edges of the photo there is nothing beyond to show.
  assert.equal(scrollFor(0, 150, 1200, view), 0);
  assert.equal(scrollFor(1, 150, 1200, view), 900);
  assert.equal(scrollFor(0.7, 10, 300, view), 0);
});

test('zoom: an area is brought into view with the least scroll', () => {
  assert.equal(scrollToShow(100, 300, 150, 200, 20), 100);
  assert.equal(scrollToShow(100, 300, 90, 120, 20), 70);
  assert.equal(scrollToShow(100, 300, 390, 420, 20), 140);
  assert.equal(scrollToShow(0, 300, 5, 20, 20), 0);
  // Too large for the view: its middle.
  assert.equal(scrollToShow(0, 300, 200, 800, 20), 350);
});

test('areas: the smallest and the step follow the zoom, down to what the mosaic needs', () => {
  assert.equal(minZone(1, 2048), 0.02);
  assert.equal(minZone(4, 2048), 0.005);
  near(minZone(20, 2048) * 2048, 8);
  // A photo so small that 8 px is more than before: nothing changes.
  assert.equal(minZone(1, 300), 0.02);
  assert.equal(stepAt(1), 0.01);
  assert.equal(stepAt(10), 0.001);
});

test('areas: a new one goes in the middle of what is in view, the same size on the screen', () => {
  const photo = { width: 2048, height: 1536 };
  const whole = newZone({ x: 0.5, y: 0.5 }, 1, photo);
  near(whole.x, 0.4);
  near(whole.y, 0.44);
  near(whole.w, 0.2);
  near(whole.h, 0.12);
  const close = newZone({ x: 0.7, y: 0.25 }, 8, photo);
  near(close.x + close.w / 2, 0.7);
  near(close.y + close.h / 2, 0.25);
  near(close.w * 8, 0.2);
  near(close.h * 8, 0.12);
  const corner = newZone({ x: 0.99, y: 0 }, 4, photo);
  near(corner.x + corner.w, 1);
  assert.equal(corner.y, 0);
});

const sides = (z: { x: number; y: number; w: number; h: number }, ...to: number[]) => [z.x, z.y, z.w, z.h].forEach((n, i) => near(n, to[i]));

test('areas: dragged, one keeps its size and stays in the photo', () => {
  const z = { x: 0.4, y: 0.4, w: 0.2, h: 0.1 };
  sides(movedBy(z, { x: 0.1, y: -0.2 }), 0.5, 0.2, 0.2, 0.1);
  sides(movedBy(z, { x: 1, y: -1 }), 0.8, 0, 0.2, 0.1);
});

test('areas: a corner dragged leaves the opposite one where it was', () => {
  const z = { x: 0.4, y: 0.4, w: 0.2, h: 0.1 };
  const least = { w: 0.02, h: 0.02 };
  sides(resizedBy(z, 'se', { x: 0.1, y: 0.05 }, least), 0.4, 0.4, 0.3, 0.15);
  sides(resizedBy(z, 'nw', { x: 0.1, y: 0.05 }, least), 0.5, 0.45, 0.1, 0.05);
  sides(resizedBy(z, 'ne', { x: 0.1, y: -0.05 }, least), 0.4, 0.35, 0.3, 0.15);
  sides(resizedBy(z, 'sw', { x: -0.1, y: 0.05 }, least), 0.3, 0.4, 0.3, 0.15);
  // Never past the opposite corner, nor out of the photo.
  sides(resizedBy(z, 'nw', { x: 1, y: 1 }, least), 0.58, 0.48, 0.02, 0.02);
  sides(resizedBy(z, 'se', { x: -1, y: -1 }, least), 0.4, 0.4, 0.02, 0.02);
  sides(resizedBy(z, 'nw', { x: -1, y: -1 }, least), 0, 0, 0.6, 0.5);
  sides(resizedBy(z, 'se', { x: 1, y: 1 }, least), 0.4, 0.4, 0.6, 0.6);
  // One marked closer in does not grow by itself.
  const tiny = { x: 0.5, y: 0.5, w: 0.005, h: 0.006 };
  sides(resizedBy(tiny, 'se', { x: 0, y: 0 }, least), 0.5, 0.5, 0.005, 0.006);
  sides(resizedBy(tiny, 'nw', { x: 0.01, y: 0.01 }, least), 0.5, 0.5, 0.005, 0.006);
});

test('areas: the mosaic covers every pixel they touch', () => {
  assert.deepEqual(pixelBox({ x: 0.1, y: 0.1, w: 0.2, h: 0.1 }, 1000, 500), { x: 100, y: 50, w: 200, h: 50 });
  assert.deepEqual(pixelBox({ x: 0.1004, y: 0.1, w: 0.2002, h: 0.1 }, 1000, 500), { x: 100, y: 50, w: 201, h: 50 });
  assert.deepEqual(pixelBox({ x: 1, y: 1, w: 0, h: 0 }, 1000, 500), { x: 999, y: 499, w: 1, h: 1 });
  assert.deepEqual(pixelBox({ x: 0, y: 0, w: 1, h: 1 }, 1000, 500), { x: 0, y: 0, w: 1000, h: 500 });
});

test('areas: the mosaic has at most 8 blocks across, and none under 8 px', () => {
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

// ---- The editor, with stand-ins for the page ----

type Handler = (e: Record<string, unknown>) => void;
const SHOWN = { w: 400, h: 300 };
const PHOTO = { width: 2048, height: 1536 };

class El {
  children: El[] = [];
  parent: El | null = null;
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  on: Record<string, Handler[]> = {};
  classes = new Set<string>();
  vars: Record<string, string> = {};
  style = Object.assign(Object.create({ setProperty: (k: string, v: string) => { this.vars[k] = v; } }), {}) as Record<string, string>;
  classList = { toggle: (c: string, on: boolean) => { if (on) this.classes.add(c); else this.classes.delete(c); } };
  hidden = false;
  textContent = '';
  tabIndex = -1;
  #scroll = [0, 0];
  // Whole pixels, as browsers do.
  get scrollLeft() { return this.#scroll[0]; }
  set scrollLeft(n: number) { this.#scroll[0] = Math.trunc(n); }
  get scrollTop() { return this.#scroll[1]; }
  set scrollTop(n: number) { this.#scroll[1] = Math.trunc(n); }
  clientWidth = SHOWN.w;
  clientHeight = SHOWN.h;
  rect = () => ({ left: 0, top: 0, width: SHOWN.w, height: SHOWN.h });
  set className(c: string) { this.classes = new Set(c.split(' ')); }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  getAttribute(k: string) { return this.attrs[k] ?? null; }
  removeAttribute(k: string) { delete this.attrs[k]; }
  append(...c: (El | string)[]) { for (const x of c) if (x instanceof El) { x.parent = this; this.children.push(x); } }
  replaceChildren(...c: El[]) { this.children = []; this.append(...c); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this); }
  closest(s: string): El | null { return this.classes.has(s.slice(1)) ? this : this.parent?.closest(s) ?? null; }
  querySelector(): El | null { return this.children[0] ?? null; }
  addEventListener(t: string, f: Handler) { (this.on[t] ??= []).push(f); }
  fire(t: string, e: Record<string, unknown> = {}) { for (const f of this.on[t] ?? []) f({ target: this, preventDefault() {}, ...e }); }
  focus() {}
  setPointerCapture() {}
  getBoundingClientRect() { return this.rect(); }
}
/** Keeps every drawing on it: two canvases with the same list are the same. */
class Canvas extends El {
  #width = 0;
  height = 0;
  log: unknown[] = [];
  get width() { return this.#width; }
  // As in a browser, a new size clears it.
  set width(w: number) { this.#width = w; this.log = []; }
  getContext() {
    const size = (x: Canvas) => [x.width, x.height];
    return {
      canvas: this, save() {}, restore() {},
      drawImage: (src: Canvas, ...n: number[]) => {
        // The whole photo again: whatever was there is gone.
        if (!n.slice(2).length) this.log = [];
        this.log.push([size(src), [...src.log], ...n]);
      },
    };
  }
}

function editor() {
  let resized = () => {};
  const made = { createElement: (t: string) => (t === 'canvas' ? new Canvas() : new El()), documentElement: { lang: 'pt-PT' }, activeElement: null };
  Object.assign(globalThis, { document: made, ResizeObserver: class { constructor(f: () => void) { resized = f; } observe() {} }, requestAnimationFrame: () => 1 });
  const [frame, stage, zones, list, summary, draw, add, tools] = Array.from({ length: 8 }, () => new El());
  const preview = new Canvas();
  const parts: Record<string, El> = {
    '[data-zoom="out"]': new El(), '[data-zoom="in"]': new El(), '[data-zoom="fit"]': new El(), '.zoom-level': new El(), '[role="status"]': new El(),
  };
  stage.querySelector = () => frame;
  tools.querySelector = ((s: string) => parts[s]) as never;
  frame.append(zones);
  const zoom = () => Number(stage.vars['--zoom']);
  zones.rect = () => ({ left: -frame.scrollLeft, top: -frame.scrollTop, width: SHOWN.w * zoom(), height: SHOWN.h * zoom() });
  /** Hides the stage, or shows it again. */
  const show = (on: boolean) => {
    stage.rect = () => ({ left: 0, top: 0, width: on ? SHOWN.w : 0, height: on ? SHOWN.h : 0 });
    frame.clientWidth = on ? SHOWN.w : 0;
    frame.clientHeight = on ? SHOWN.h : 0;
    if (!on) frame.scrollLeft = frame.scrollTop = 0;
    frame.fire('scroll');
    resized();
  };
  let changes = 0;
  let uncovered = 0;
  const M = { zone: '{n}', zoneFace: 'face {n}', zonePlate: 'plate {n}', zoneOn: '', zoneOff: '', zoneDelete: '', zoneDeleteName: '', zonesNone: '', zonesCount: '', drawing: '', zoomLevel: '{n}×', zoomSay: '', zoomWhole: '' };
  const ed = zoneEditor({ stage, zoom: tools, preview, zones, list, summary, draw, add }, { M, onChange: () => { changes++; }, onUncover: () => { uncovered++; } });
  const open = () => ed.open(Object.assign(new Canvas(), PHOTO, { log: ['photo'] }));
  open();
  /** Where a point of the photo is on the screen now. */
  const screen = (x: number, y: number) => ({ clientX: x * SHOWN.w * zoom() - frame.scrollLeft, clientY: y * SHOWN.h * zoom() - frame.scrollTop });
  const pointer = (type: string, id: number, p: { clientX: number; clientY: number }, target: El = zones, pointerType = 'touch') => frame.fire(type, { pointerId: id, isPrimary: id === 1, button: 0, pointerType, target, ...p });
  /** One finger, or the mouse, from a point to another, and the click after. */
  const swipe = (target: El, dx: number, dy: number, pointerType = 'touch', from = { clientX: 200, clientY: 150 }) => {
    const to = { clientX: from.clientX + dx, clientY: from.clientY + dy };
    pointer('pointerdown', 1, from, target, pointerType);
    for (const k of [0.25, 0.5, 1]) pointer('pointermove', 1, { clientX: from.clientX + dx * k, clientY: from.clientY + dy * k }, target, pointerType);
    pointer('pointerup', 1, to, target, pointerType);
    zones.fire('click', { target });
  };
  const handle = (corner: string) => zones.children.find((c) => c.dataset.corner === corner);
  /** Ctrl and the wheel, over a point of the photo. */
  const wheel = (x: number, y: number, times: number, deltaY = -40) => {
    for (let i = 0; i < times; i++) frame.fire('wheel', { ctrlKey: true, metaKey: false, deltaY, deltaMode: 0, ...screen(x, y) });
  };
  const drag = (a: [number, number], b: [number, number]) => {
    draw.fire('click');
    pointer('pointerdown', 1, screen(...a));
    pointer('pointermove', 1, screen(...b));
    pointer('pointerup', 1, screen(...b));
  };
  return { ed, open, show, frame, stage, zones, draw, add, parts, zoom, screen, pointer, wheel, drag, swipe, handle, changes: () => changes, uncovered: () => uncovered };
}

test('editor: the many small steps of a trackpad do not move the point under the pointer', () => {
  const e = editor();
  const p = { clientX: 251, clientY: 167 };
  for (let i = 0; i < 50; i++) e.frame.fire('wheel', { ctrlKey: true, metaKey: false, deltaY: -3, deltaMode: 0, ...p });
  assert.ok(e.zoom() > 4);
  const now = e.screen(p.clientX / SHOWN.w, p.clientY / SHOWN.h);
  near(now.clientX, p.clientX, 1);
  near(now.clientY, p.clientY, 1);
});

test('editor: a suggestion says so until the person moves it, not when they turn it off', () => {
  const plate = { x: 0.45, y: 0.45, w: 0.1, h: 0.1, on: true, auto: 'plate' };
  const now = (e: ReturnType<typeof editor>) => {
    const node = e.zones.children[0];
    return [e.ed.zones[0].auto, node.classes.has('auto'), node.children[0].textContent.startsWith('plate 1')];
  };
  const e = editor();
  e.ed.set([{ ...plate }]);
  e.swipe(e.zones.children[0], 0, 0);
  assert.equal(e.ed.zones[0].on, false);
  assert.deepEqual(now(e), ['plate', true, true]);
  e.swipe(e.zones.children[0], 40, 30, 'mouse');
  assert.deepEqual(now(e), [undefined, false, false]);
  // By keyboard too.
  const k = editor();
  k.ed.set([{ ...plate }]);
  k.zones.fire('keydown', { key: 'ArrowLeft', shiftKey: false, target: k.zones.children[0] });
  assert.deepEqual(now(k), [undefined, false, false]);
  // A second finger undoes the drag, and with it this.
  const two = editor();
  two.ed.set([{ ...plate }]);
  const from = { clientX: 200, clientY: 150 };
  two.pointer('pointerdown', 1, from, two.zones.children[0], 'mouse');
  two.pointer('pointermove', 1, { clientX: 260, clientY: 150 }, two.zones.children[0], 'mouse');
  assert.deepEqual(now(two), [undefined, false, false]);
  two.pointer('pointerdown', 2, { clientX: 100, clientY: 100 });
  assert.deepEqual(now(two), ['plate', true, true]);
});

test('editor: a search that ends under a finger leaves it the area it is on', () => {
  const plate = { x: 0.45, y: 0.45, w: 0.1, h: 0.1, on: true, auto: 'plate' };
  const mine = { x: 0.1, y: 0.1, w: 0.1, h: 0.1, on: true };
  const e = editor();
  e.ed.set([{ ...plate }, mine]);
  const from = { clientX: 200, clientY: 150 };
  e.pointer('pointerdown', 1, from, e.zones.children[0], 'mouse');
  // The same plate again, and another one.
  e.ed.set([mine, { ...plate }, { ...plate, x: 0.8 }]);
  assert.equal(e.ed.zones.length, 3);
  e.pointer('pointermove', 1, { clientX: 254, clientY: 150 }, e.zones, 'mouse');
  e.pointer('pointerup', 1, { clientX: 254, clientY: 150 }, e.zones, 'mouse');
  const moved = e.ed.zones.filter((z: { auto?: string }) => !z.auto);
  assert.equal(moved.length, 2);
  assert.ok(moved.includes(mine) && mine.x === 0.1);
  assert.ok(moved.some((z: { x: number }) => z.x > 0.55));
  // With no finger down, the search has the last word.
  e.ed.set([mine]);
  assert.deepEqual(e.ed.zones, [mine]);
});

test('editor: an area drawn over the same place is the same at any zoom', () => {
  const marks = [0, 2, 5].map((times) => {
    const e = editor();
    e.wheel(0.3, 0.6, times);
    e.drag([0.28, 0.58], [0.33, 0.62]);
    assert.equal(e.ed.zones.length, 1);
    return { zoom: e.zoom(), z: e.ed.zones[0] };
  });
  assert.equal(marks[0].zoom, 1);
  assert.ok(marks[2].zoom > marks[1].zoom && marks[1].zoom > 2);
  for (const { z } of marks) for (const k of ['x', 'y', 'w', 'h'] as const) near(z[k], marks[0].z[k]);
});

test('editor: what is sent depends on the areas, never on the zoom', () => {
  const areas = [{ x: 0.1, y: 0.2, w: 0.05, h: 0.03, on: true }, { x: 0.71, y: 0.64, w: 0.004, h: 0.0055, on: true }, { x: 0.5, y: 0.5, w: 0.1, h: 0.1, on: false }];
  const sent = (act: (e: ReturnType<typeof editor>) => void) => {
    const e = editor();
    e.ed.set(areas.map((z) => ({ ...z })));
    const before = e.changes();
    act(e);
    // Zooming is not a change to the photo: a draft, or a confirmation, stays.
    assert.equal(e.changes(), before);
    const { shot, hidden } = e.ed.shot();
    return { size: [shot.width, shot.height], drawn: shot.log, hidden };
  };
  const whole = sent(() => {});
  assert.deepEqual(whole.size, [PHOTO.width, PHOTO.height]);
  assert.equal(whole.hidden.length, 2);
  assert.match(JSON.stringify(whole.drawn), /photo/);
  assert.deepEqual(sent((e) => e.wheel(0.7, 0.6, 9)), whole);
  assert.deepEqual(sent((e) => { for (let i = 0; i < 4; i++) e.parts['[data-zoom="in"]'].fire('click'); }), whole);
  assert.deepEqual(sent((e) => { e.wheel(0.2, 0.2, 9); e.parts['[data-zoom="fit"]'].fire('click'); }), whole);
});

test('editor: a small plate can be marked closer in, a tap never is', () => {
  const plate = [[0.6, 0.4], [0.615, 0.409]] as [[number, number], [number, number]];
  const e = editor();
  e.drag(...plate);
  assert.equal(e.ed.zones.length, 0);
  e.wheel(0.6, 0.4, 9);
  e.drag(...plate);
  assert.equal(e.ed.zones.length, 1);
  const p = e.screen(0.605, 0.405);
  e.draw.fire('click');
  e.pointer('pointerdown', 1, p);
  e.pointer('pointerup', 1, { clientX: p.clientX + 3, clientY: p.clientY + 3 });
  assert.equal(e.ed.zones.length, 1);
});

test('editor: a second finger while drawing zooms and leaves no area behind', () => {
  const e = editor();
  e.draw.fire('click');
  e.pointer('pointerdown', 1, { clientX: 100, clientY: 100 });
  e.pointer('pointermove', 1, { clientX: 140, clientY: 130 });
  assert.equal(e.zones.children.length, 1);
  e.pointer('pointerdown', 2, { clientX: 240, clientY: 130 });
  assert.equal(e.zones.children.length, 0);
  // The point between the fingers, 190 and 130 from the corner, stays there.
  e.pointer('pointermove', 1, { clientX: 90, clientY: 130 });
  e.pointer('pointermove', 2, { clientX: 290, clientY: 130 });
  near(e.zoom(), 2);
  near(e.screen(190 / SHOWN.w, 130 / SHOWN.h).clientX, 190);
  near(e.screen(190 / SHOWN.w, 130 / SHOWN.h).clientY, 130);
  // The finger left moves the photo, and draws nothing.
  e.pointer('pointerup', 2, { clientX: 290, clientY: 130 });
  const from = e.frame.scrollLeft;
  e.pointer('pointermove', 1, { clientX: 60, clientY: 130 });
  near(e.frame.scrollLeft, from + 30);
  e.pointer('pointerup', 1, { clientX: 60, clientY: 130 });
  assert.equal(e.ed.zones.length, 0);
  // Still drawing: the next finger alone marks one.
  assert.equal(e.draw.attrs['aria-pressed'], 'true');
  e.pointer('pointerdown', 1, { clientX: 100, clientY: 100 });
  e.pointer('pointermove', 1, { clientX: 160, clientY: 140 });
  e.pointer('pointerup', 1, { clientX: 160, clientY: 140 });
  assert.equal(e.ed.zones.length, 1);
});

test('editor: moving an enlarged photo over an area does not turn it off', async () => {
  const e = editor();
  e.ed.set([{ x: 0.4, y: 0.4, w: 0.2, h: 0.2, on: true }]);
  e.wheel(0.5, 0.5, 2);
  e.pointer('pointerdown', 1, { clientX: 200, clientY: 150 });
  e.pointer('pointermove', 1, { clientX: 170, clientY: 150 });
  e.pointer('pointerup', 1, { clientX: 170, clientY: 150 });
  e.zones.fire('click', { target: e.zones.children[0] });
  assert.equal(e.ed.zones[0].on, true);
  await new Promise((ok) => { setTimeout(ok, 5); });
  e.zones.fire('click', { target: e.zones.children[0] });
  assert.equal(e.ed.zones[0].on, false);
});

const ONE = () => ({ x: 0.4, y: 0.4, w: 0.2, h: 0.2, on: true });

test('editor: the mouse drags any area, and letting go does not turn it off', () => {
  const e = editor();
  e.ed.set([ONE()]);
  e.swipe(e.zones.children[0], 40, 30, 'mouse');
  // All but the first 6 px, which only tell a drag from a press.
  const z = e.ed.zones[0];
  sides(z, 0.4 + (40 - 4.8) / SHOWN.w, 0.4 + (30 - 3.6) / SHOWN.h, 0.2, 0.2);
  assert.equal(z.on, true);
  assert.equal(e.uncovered(), 1);
  assert.ok(e.handle('se'));
});

test('editor: a swipe over an area scrolls or moves the photo; the area stays', () => {
  const e = editor();
  e.ed.set([ONE()]);
  // With the whole photo in view the browser takes it, to scroll the page.
  e.pointer('pointerdown', 1, { clientX: 200, clientY: 150 }, e.zones.children[0]);
  e.pointer('pointermove', 1, { clientX: 200, clientY: 170 }, e.zones.children[0]);
  e.pointer('pointercancel', 1, { clientX: 200, clientY: 170 }, e.zones.children[0]);
  sides(e.ed.zones[0], 0.4, 0.4, 0.2, 0.2);
  e.wheel(0.5, 0.5, 2);
  const from = e.frame.scrollLeft;
  e.swipe(e.zones.children[0], -60, 0);
  sides(e.ed.zones[0], 0.4, 0.4, 0.2, 0.2);
  assert.ok(e.frame.scrollLeft > from + 40);
  assert.equal(e.uncovered(), 0);
});

test('editor: a finger that stays on an area picks it up, without turning it off', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const e = editor();
  e.ed.set([ONE()]);
  const area = e.zones.children[0];
  e.pointer('pointerdown', 1, { clientX: 200, clientY: 150 }, area);
  assert.equal(e.handle('nw'), undefined);
  t.mock.timers.tick(400);
  assert.ok(e.handle('nw'));
  e.pointer('pointermove', 1, { clientX: 210, clientY: 150 }, area);
  e.pointer('pointermove', 1, { clientX: 250, clientY: 150 }, area);
  e.pointer('pointerup', 1, { clientX: 250, clientY: 150 }, area);
  e.zones.fire('click', { target: area });
  sides(e.ed.zones[0], 0.4 + 44 / SHOWN.w, 0.4, 0.2, 0.2);
  assert.equal(e.ed.zones[0].on, true);
  // Let go without moving: chosen, and nothing else.
  t.mock.timers.tick(1);
  const was = { ...e.ed.zones[0] };
  const n = e.uncovered();
  e.pointer('pointerdown', 1, { clientX: 240, clientY: 150 }, area);
  e.pointer('pointerup', 1, { clientX: 240, clientY: 150 }, area);
  assert.deepEqual(e.ed.zones[0], was);
  assert.equal(e.uncovered(), n);
});

test('editor: the area just drawn has handles, and a finger drags them and it at once', () => {
  const e = editor();
  e.drag([0.4, 0.4], [0.6, 0.6]);
  e.swipe(e.handle('se')!, 40, 30);
  sides(e.ed.zones[0], 0.4, 0.4, 0.3, 0.3);
  e.swipe(e.handle('nw')!, 20, 15);
  sides(e.ed.zones[0], 0.45, 0.45, 0.25, 0.25);
  const { x } = e.ed.zones[0];
  e.swipe(e.zones.children[0], 40, 0);
  assert.ok(e.ed.zones[0].x > x + 0.05);
  assert.equal(e.ed.zones[0].on, true);
  assert.equal(e.uncovered(), 3);
  // A press on the photo itself puts them away.
  e.pointer('pointerdown', 1, { clientX: 5, clientY: 5 });
  e.pointer('pointerup', 1, { clientX: 5, clientY: 5 });
  assert.equal(e.handle('se'), undefined);
  // None while drawing another photo, either.
  e.ed.open(Object.assign(new Canvas(), PHOTO), [ONE()]);
  assert.equal(e.handle('se'), undefined);
});

test('editor: a handle held outside its area still takes it to the edge of the photo', () => {
  const e = editor();
  e.drag([0.4, 0.4], [0.6, 0.6]);
  // 20 px out from the corner, and 20 px out of the photo.
  e.swipe(e.handle('se')!, 160, 120, 'touch', { clientX: 260, clientY: 200 });
  sides(e.ed.zones[0], 0.4, 0.4, 0.6, 0.6);
});

test('editor: the page is told once an area was moved or resized, not when that is given up', () => {
  const e = editor();
  e.drag([0.4, 0.4], [0.6, 0.6]);
  const told = (act: () => void) => { const n = e.changes(); act(); return e.changes() - n; };
  assert.equal(told(() => e.swipe(e.handle('se')!, 20, 20)), 1);
  assert.equal(told(() => e.swipe(e.zones.children[0], 30, 0)), 1);
  assert.equal(told(() => e.zones.fire('keydown', { key: 'ArrowLeft', shiftKey: false, target: e.zones.children[0] })), 1);
  assert.equal(told(() => {
    e.pointer('pointerdown', 1, { clientX: 240, clientY: 180 }, e.handle('se'));
    e.pointer('pointermove', 1, { clientX: 260, clientY: 190 }, e.handle('se'));
    e.pointer('pointercancel', 1, { clientX: 260, clientY: 190 }, e.handle('se'));
  }), 0);
});

test('editor: a second finger, or the browser, leaves a dragged area as it was', () => {
  for (const how of ['pinch', 'cancel']) {
    const e = editor();
    e.drag([0.4, 0.4], [0.6, 0.6]);
    const was = { ...e.ed.zones[0] };
    const grip = e.handle('se')!;
    e.pointer('pointerdown', 1, { clientX: 240, clientY: 180 }, grip);
    e.pointer('pointermove', 1, { clientX: 180, clientY: 140 }, grip);
    assert.ok(e.ed.zones[0].w < was.w);
    if (how === 'pinch') e.pointer('pointerdown', 2, { clientX: 300, clientY: 140 });
    else e.pointer('pointercancel', 1, { clientX: 180, clientY: 140 }, grip);
    assert.deepEqual(e.ed.zones[0], was);
  }
});

test('editor: the keys move and resize by less closer in, and never make a small area jump', () => {
  const e = editor();
  const key = (k: string, shiftKey = false) => e.zones.fire('keydown', { key: k, shiftKey, target: e.zones.children[0] });
  e.ed.set([{ x: 0.5, y: 0.5, w: 0.006, h: 0.008, on: true }]);
  key('ArrowLeft', true);
  near(e.ed.zones[0].w, 0.006);
  key('ArrowRight');
  near(e.ed.zones[0].x, 0.51);
  e.wheel(0.5, 0.5, 9);
  key('ArrowRight');
  near(e.ed.zones[0].x, 0.51 + 0.01 / e.zoom());
});

test('editor: hidden while it is sent and shown again, the view is the same', () => {
  const e = editor();
  e.wheel(0.7, 0.4, 5);
  const was = [e.zoom(), e.frame.scrollLeft, e.frame.scrollTop];
  e.show(false);
  assert.equal(e.zoom(), was[0]);
  e.show(true);
  assert.equal(e.zoom(), was[0]);
  near(e.frame.scrollLeft, was[1], 1.01);
  near(e.frame.scrollTop, was[2], 1.01);
});

test('editor: the wheel alone is the page’s, and another photo opens whole', () => {
  const e = editor();
  e.frame.fire('wheel', { ctrlKey: false, metaKey: false, deltaY: -100, deltaMode: 0, clientX: 10, clientY: 10, preventDefault: () => assert.fail('taken') });
  assert.equal(e.zoom(), 1);
  e.wheel(0.9, 0.9, 4);
  assert.ok(e.zoom() > 1 && e.frame.scrollLeft > 0);
  // The faces found meanwhile leave the view alone.
  const zoom = e.zoom();
  e.ed.set([]);
  assert.equal(e.zoom(), zoom);
  e.open();
  assert.equal(e.zoom(), 1);
  assert.equal(e.frame.scrollLeft, 0);
  assert.equal(e.parts['.zoom-level'].textContent, '1×');
  assert.equal(e.parts['[data-zoom="out"]'].attrs['aria-disabled'], 'true');
});

test('the zoom buttons: named, in both languages, and the texts reach the script', () => {
  for (const [lang, names] of [['pt', ['Reduzir', 'Ampliar', 'Foto inteira']], ['en', ['Zoom out', 'Zoom in', 'Whole photo']]] as const) {
    const html = zoneStage(lang, '<foto>');
    for (const name of names) assert.ok(html.includes(name), name);
    assert.ok(html.includes('aria-label="&lt;foto&gt;"'));
    assert.equal(html.match(/<button type="button"/g)?.length, 3);
    const page = uploadPage(lang, { user: { id: 'u', osm_name: 'Ana', role: 'contributor' } as never, enabled: true });
    assert.ok(page.includes(names[2]) && page.includes('id="zoom"'));
    for (const key of ['zoomLevel', 'zoomSay', 'zoomWhole']) assert.equal(typeof uploadMsg(page)[key], 'string', key);
  }
});
