// The home page map: its markup and CSP (src/homemap.ts), and the pure parts of
// the browser script (public/mapsites.js).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ASK, ASK_RING, FULL_Z, SQUARE, SQUARE_BUFFER, answerPath, askCirclePaint, askMarkLayout, askSquareLayout, askSquarePaint, byPhoto, circlePaint, evseStations, exactStation, fitBox, foundText, goBack, hintEscape, placed, isLocationSite, knownTiles,
  layerFilter, locationSummary, nearest, openSite, pins, placeBox, plural, readContrast, readFilter, readQuery, readSites,
  ringRadius, searchUrl, shownPhoto, siteFeatures, squareImage, squareLayout, stationSummary, withinView,
} from '../public/mapsites.js';
import { findPlace, readPlace } from '../public/nominatim.js';
import { MAPTILES, NOMINATIM, mapConfig } from '../src/homemap.ts';
import worker from '../src/index.ts';
import type { Site } from '../src/sites.ts';
import { QUESTIONS_ANCHOR, homePage } from '../src/pages.ts';
import { d1 } from './d1.ts';

const get = (path: string) =>
  worker.fetch(new Request(`https://olhaoposto.ocarroeletrico.com${path}`), { DB: d1() } as never, {} as never);
const configOf = (page: string) => JSON.parse(page.match(/<script type="application\/json" id="map-config">(.*?)<\/script>/s)![1]);

test('home page: the map, its filter, contrast toggle, legend and strings, in both languages', () => {
  for (const [lang, upload, station, location, asks] of [
    ['pt', '/enviar', '/postos/', '/locais/', 'Com perguntas'], ['en', '/en/upload', '/en/stations/', '/en/locations/', 'With questions'],
  ] as const) {
    const page = homePage(lang);
    assert.ok(page.includes('<script type="module" src="/homemap.js"></script>'));
    assert.deepEqual([...page.matchAll(/data-filter="(\w+)" aria-pressed="(\w+)"/g)].map((m) => [m[1], m[2]]),
      [['all', 'true'], ['photo', 'false'], ['missing', 'false'], ['asks', 'false']]);
    // The filter of the questions shows the mark it leaves on the map.
    assert.ok(page.includes(`<button type="button" data-filter="asks" aria-pressed="false"><span class="pin station photo asks" aria-hidden="true"></span>${asks}</button>`));
    assert.ok(page.includes('class="map-contrast" aria-pressed="false"'));
    // Only the locations' swatches have a number.
    assert.deepEqual([...page.matchAll(/<li><span class="pin ([\w ]+)" aria-hidden="true">(\d?)<\/span>/g)].map((m) => [m[1], m[2]]),
      [['station photo', ''], ['station', ''], ['location photo', '5'], ['location', '5'], ['station photo asks', '']]);
    assert.ok(page.includes('class="map-panel" aria-live="polite"'));
    const config = configOf(page);
    assert.deepEqual(config, mapConfig(lang));
    assert.deepEqual([config.paths.upload, config.paths.station, config.paths.location], [upload, station, location]);
    assert.equal(config.paths.search, lang === 'pt' ? '/pesquisa' : '/en/search');
    // The search box says where unmatched text goes, in the field's own hint.
    assert.match(page, /<p id="q-hint" class="hint">[^<]*<span class="map-hint">[^<]*38\.72, -9\.14[^<]*<\/span> <span class="map-hint">[^<]*Nominatim[^<]*<\/span><\/p>/);
    // The search works without the map, once, in the top bar and with a name of its own.
    assert.equal(page.match(/role="search"/g)?.length, 1);
    assert.ok(page.indexOf('role="search"') < page.indexOf('</header>'));
    assert.match(page, /<label class="sr-only" for="q">[^<]+<\/label>\s*<input id="q" name="q"[^>]*aria-describedby="q-hint">/);
    assert.match(page, /<button type="submit" aria-label="[^"]+"><svg aria-hidden="true"/);
  }
  assert.deepEqual(Object.keys(mapConfig('pt').t), Object.keys(mapConfig('en').t));
});

test('home page CSP: the basemap host, Nominatim and our own worker, only there', async () => {
  for (const path of ['/', '/en/']) {
    const csp = (await get(path)).headers.get('content-security-policy')!;
    const rule = (name: string) => csp.split('; ').find((r) => r.startsWith(`${name} `)) ?? '';
    assert.equal(rule('connect-src'), `connect-src 'self' ${MAPTILES} ${NOMINATIM}`);
    assert.equal(NOMINATIM, 'https://nominatim.openstreetmap.org');
    assert.equal(rule('worker-src'), "worker-src 'self'");
    assert.equal(rule('img-src'), "img-src 'self' https://pictures.ocarroeletrico.com data:");
    assert.equal(rule('script-src'), "script-src 'self'");
    assert.ok(!/unsafe|blob:/.test(csp));
  }
  for (const path of ['/privacidade', '/pesquisa']) {
    const csp = (await get(path)).headers.get('content-security-policy')!;
    assert.ok(!csp.includes('maptiles') && !csp.includes('worker-src') && !csp.includes('data:'));
  }
});

test('basemap: a tile the file does not have is an error, not an empty tile', async () => {
  const read = (data: unknown) => knownTiles(async () => ({ data }), (url) => Object.assign(new Error(url), { status: 404 }));
  const tile = { type: 'arrayBuffer', url: 'pmtiles://x/4/6/5' };
  const abort = new AbortController();
  for (const none of [new Uint8Array(), null]) await assert.rejects(read(none)(tile, abort), { status: 404, message: tile.url });
  const bytes = new Uint8Array([1]);
  assert.equal((await read(bytes)(tile, abort)).data, bytes);
  // The file's own description is an object, with no length.
  assert.deepEqual(await read({ minzoom: 0 })({ type: 'json', url: 'pmtiles://x' }, abort), { data: { minzoom: 0 } });
});

const SITES: Site[] = [
  ['A-1', 38.7, -9.1, 1, 1, 'x'], ['HUB-w1', 41.1, -8.6, 17, 0, null],
];

test('sites: kind, features, the filter of each layer and what is remembered', () => {
  assert.deepEqual(['HUB-w1', 'EST-r2', 'HUB-x', 'OSM-w1', 'EST-w1-2'].map(isLocationSite), [true, true, false, false, false]);
  assert.deepEqual(siteFeatures(SITES).features.map((f) => [f.geometry.coordinates, f.properties.loc, f.properties.ph]),
    [[[-9.1, 38.7], 0, 1], [[-8.6, 41.1], 1, 0]]);
  assert.deepEqual(layerFilter(null, 'all'), ['all']);
  assert.deepEqual(layerFilter(1, 'all'), ['all', ['==', ['get', 'loc'], 1]]);
  assert.deepEqual(layerFilter(0, 'missing'), ['all', ['==', ['get', 'loc'], 0], ['==', ['get', 'ph'], 0]]);
  assert.deepEqual(layerFilter(null, 'photo'), ['all', ['==', ['get', 'ph'], 1]]);
  assert.deepEqual(['photo', 'missing', 'asks', 'x', null].map(readFilter), ['photo', 'missing', 'asks', 'all', 'all']);
  assert.deepEqual([readContrast(null, true), readContrast(null, false), readContrast('0', true), readContrast('1', false)],
    [true, false, false, true]);
});

test('sites with questions: their filter, their ring outside the point, and where they are answered', () => {
  const asking: Site = ['A-1', 38.7, -9.1, 1, 1, 'x', null, ['A-1']];
  // A file from before the questions, or a site without any, has no eighth value.
  assert.deepEqual(siteFeatures([asking, ...SITES]).features.map((f) => f.properties.q), [1, 0, 0]);
  const q = ['==', ['get', 'q'], 1];
  assert.deepEqual(layerFilter(null, 'asks'), ['all', q]);
  // The layers that mark them follow the filter and still show only these.
  assert.deepEqual(layerFilter(0, 'missing', true), ['all', ['==', ['get', 'loc'], 0], ['==', ['get', 'ph'], 0], q]);
  assert.deepEqual(layerFilter(1, 'all', true), ['all', ['==', ['get', 'loc'], 1], q]);
  // All of the ring is outside the point's own border: the blue and the amber stay whole.
  const { photo, none } = pins(false);
  const { width, edge, dotWidth, dotEdge } = ASK_RING;
  assert.deepEqual(askCirclePaint(false)['circle-radius'], ['case', ['==', ['get', 'ph'], 1], photo.radius + photo.width + width, none.radius + none.width + width]);
  assert.deepEqual(askCirclePaint(true)['circle-radius'], ['case', ['==', ['get', 'ph'], 1], photo.dot + photo.dotWidth + dotWidth, none.dot + none.dotWidth + dotWidth]);
  assert.equal(ASK, '#7C5CE0');
  // Violet and navy are too close in colour: a white edge and a wide ring tell them apart.
  assert.deepEqual([askCirclePaint(false), askCirclePaint(true)].map((p) => [p['circle-color'], p['circle-stroke-color'], p['circle-stroke-width']]),
    [[ASK, '#FFFFFF', edge], [ASK, '#FFFFFF', dotEdge]]);
  assert.deepEqual(askSquarePaint, { 'icon-color': ASK, 'icon-halo-color': '#FFFFFF', 'icon-halo-width': edge });
  assert.ok(width > 2 * photo.width && dotWidth > 2 * photo.dotWidth);
  assert.ok((askSquareLayout()['icon-size'][2] as number) > (squareLayout(false)['icon-size'] as unknown[] as number[])[2]);
  // High contrast says it with a character, not a colour, that hides nothing.
  for (const dot of [true, false]) {
    const mark = askMarkLayout(dot);
    assert.deepEqual([mark['text-field'], mark['text-allow-overlap'], mark['text-ignore-placement']], ['?', true, true]);
    // MapLibre works a layout's zoom out at the tile's whole zoom: FULL_Z is not one.
    assert.ok(!JSON.stringify(mark).includes('"zoom"'));
  }
  assert.deepEqual(askMarkLayout(true)['text-offset'], ['literal', [0.55, -0.55]]);
  // From FULL_Z a location's is at the corner of its square, clear of its number.
  assert.equal(askMarkLayout(false)['text-offset'][0], 'case');
  // The chosen site's ring goes around the violet one and its edge.
  assert.ok(ringRadius(asking, false) > photo.radius + photo.width + width + edge);
  const paths = { station: '/postos/', location: '/locais/' };
  assert.equal(answerPath('A-1', ['A-1'], paths), `/postos/A-1#${QUESTIONS_ANCHOR}`);
  assert.equal(answerPath('HUB-w1', ['A-1'], paths), `/postos/A-1#${QUESTIONS_ANCHOR}`);
  assert.equal(answerPath('HUB-w1', ['A-1', 'B-1'], paths), `/locais/HUB-w1#${QUESTIONS_ANCHOR}`);
  assert.deepEqual([answerPath('A-1', [], paths), answerPath('A-1', undefined, paths)], [null, null]);
});

test('paint: navy and amber, or filled and hollow black, 1.5 times larger', () => {
  assert.deepEqual(byPhoto(false, 'fill'), ['case', ['==', ['get', 'ph'], 1], '#2C4A6B', '#F2B33D']);
  assert.deepEqual(byPhoto(true, 'fill'), ['case', ['==', ['get', 'ph'], 1], '#000000', '#FFFFFF']);
  assert.equal(pins(true).none.stroke, '#000000');
  assert.equal(pins(true).scale, 1.5);
  assert.deepEqual(circlePaint(false, true)['circle-radius'], byPhoto(false, 'dot'));
  const size = (contrast: boolean) => squareLayout(contrast)['icon-size'] as unknown[];
  assert.equal(size(true)[2], (size(false)[2] as number) * 1.5);
  assert.equal(ringRadius(SITES[1], true) > ringRadius(SITES[1], false), true);
  assert.ok(FULL_Z > 10 && FULL_Z <= 11);
});

test('the square image: a distance field with its edge at 191', () => {
  const { width, data } = squareImage();
  assert.equal(width, SQUARE + 2 * SQUARE_BUFFER);
  const alpha = (x: number, y: number) => data[(y * width + x) * 4 + 3];
  const mid = width / 2;
  assert.equal(alpha(mid, mid), 255);
  assert.equal(alpha(0, 0), 0);
  // The pixels either side of the left edge straddle 191.
  assert.ok(alpha(SQUARE_BUFFER - 1, mid) < 191 && alpha(SQUARE_BUFFER, mid) > 191);
});

test('the border of a location fits in its image, in both modes and every size', () => {
  // The field ends 6 px outside the shape. A border that needs them all paints the
  // whole image, corners too: a square shadow around the location.
  for (const contrast of [false, true]) {
    const { photo, none } = pins(contrast);
    const sizes = (squareLayout(contrast)['icon-size'] as unknown[]).filter((_, i) => i >= 2 && i % 2 === 0) as number[];
    assert.equal(sizes.length, 3);
    for (const size of sizes) {
      for (const { width } of [photo, none]) assert.ok(width / size <= 4.5, `${width} px at ${size}`);
    }
  }
  // The white edge of the violet ring too, which a later change could widen.
  const rings = (askSquareLayout()['icon-size'] as unknown[]).filter((_, i) => i >= 2 && i % 2 === 0) as number[];
  for (const size of rings) assert.ok(askSquarePaint['icon-halo-width'] / size <= 4.5, `ring at ${size}`);
  // The same rounded corner whatever the image's side.
  const { width: side, data } = squareImage();
  const inside = (x: number, y: number) => data[(y * side + x) * 4 + 3] > 191;
  const cut = Math.floor(SQUARE * 0.07);
  assert.ok(!inside(SQUARE_BUFFER + cut, SQUARE_BUFFER + cut) && inside(SQUARE_BUFFER + 2 * cut, SQUARE_BUFFER + 2 * cut));
});

test('taps, texts and static links', () => {
  assert.equal(nearest([{ id: 'far', x: 20, y: 0 }, { id: 'near', x: 3, y: 4 }], { x: 0, y: 0 }), 'near');
  assert.equal(nearest([], { x: 0, y: 0 }), null);
  assert.deepEqual([1, 3].map((n) => plural(['1 posto', '{n} postos'], n)), ['1 posto', '3 postos']);
  assert.equal(shownPhoto({ photoId: 'abcdef1234', sizes: { main: { url: 'https://p/x.jpg' } } }), 'https://p/x.jpg?v=abcdef12');
});

test('panel counts: a station and a hub with its areas', () => {
  const main = { photoId: 'm', target: 'A-1', panoramax: 'https://pano' };
  assert.deepEqual(stationSummary({ photo: main, photos: [{ id: 'o' }], points: [{ photo: main }, { photo: null }] }),
    { photos: 2, sockets: 2, socketsMissing: 1, panoramax: 'https://pano' });
  const area = { id: 'EST-w2', name: 'a', floor: '-1', stations: ['A-1', 'B-1'], photo: null, photos: [] };
  const hub = {
    level: 'hub', photo: null, photos: [{ part: 'entrance' }],
    stations: [{ id: 'A-1', operator: 'Op', hasPhoto: true }, { id: 'B-1', operator: 'Op', hasPhoto: false }, { id: 'C-1', operator: null, hasPhoto: false }],
    stationAreas: [area, { ...area, id: 'EST-w3', stations: [] }],
  };
  assert.deepEqual(locationSummary(hub), {
    stations: 3, withPhoto: 1, ownPhotos: 1, missing: ['overview', 'signs'],
    areas: [{ id: 'EST-w2', name: 'a', floor: '-1', stations: 2, operators: ['Op'] }], outside: ['C-1'],
  });
  // An area with a photo and no public station: no row, the photo still counts.
  const empty = locationSummary({ ...hub, photos: [], stationAreas: [{ ...area, id: 'EST-w4', stations: [], photo: {} }] });
  assert.deepEqual([empty.ownPhotos, empty.areas], [1, []]);
  const alone = locationSummary({ ...hub, level: 'stationArea', stationAreas: [] });
  assert.deepEqual([alone.areas, alone.outside], [[], []]);
});

test('sites: waits on 503 twice, and says nothing once the load is given up', async () => {
  const answer = (status: number, sites: unknown[] = []) =>
    ({ ok: status === 200, status, headers: { get: () => '5' }, json: async () => ({ sites }) });
  const run = async (statuses: number[], alive: boolean[] = []) => {
    const log: unknown[] = [];
    const got = await readSites({
      get: async () => answer(statuses.shift()!, SITES),
      wait: async (ms) => log.push(ms),
      live: () => alive.shift() ?? true,
      preparing: () => log.push('preparing'),
    });
    return [got?.length ?? null, log];
  };
  assert.deepEqual(await run([503, 200]), [2, ['preparing', 5000]]);
  assert.deepEqual(await run([503, 503, 503]), [null, ['preparing', 5000, 'preparing', 5000]]);
  // Given up before the 503 arrived, or during the wait.
  assert.deepEqual(await run([503], [false]), [null, []]);
  assert.deepEqual(await run([503], [true, false]), [null, ['preparing', 5000]]);
  await assert.rejects(run([500]));
});

test('map start: bounded by an unbroken interval in view', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const never = new Promise(() => {});
  const page = (hidden = false) => Object.assign(new EventTarget(), { hidden });
  const turn = (p: ReturnType<typeof page>, hidden: boolean) => {
    p.hidden = hidden;
    p.dispatchEvent(new Event('visibilitychange'));
  };
  const watch = (p: ReturnType<typeof page>) => {
    const got = { failed: false };
    withinView(never, 30, p).catch(() => { got.failed = true; });
    return got;
  };
  const passes = async (ms: number) => {
    t.mock.timers.tick(ms);
    await new Promise(setImmediate);
  };
  await withinView(Promise.resolve(), 30, page());
  await assert.rejects(withinView(Promise.reject(new Error('layers')), 30, page()), /layers/);
  const shown = page();
  const a = watch(shown);
  await passes(30);
  assert.ok(a.failed);
  // Hidden from the start, then hidden for most of the interval: it starts over.
  const away = page(true);
  const b = watch(away);
  await passes(1000);
  turn(away, false);
  await passes(10);
  turn(away, true);
  await passes(19);
  turn(away, false);
  await passes(29);
  assert.ok(!b.failed);
  await passes(1);
  assert.ok(b.failed);
});

test('home search: the first Escape puts the hint away, and only that', () => {
  const [empty, filled, button] = [{ value: '' }, { value: 'Porto' }, {}];
  const press = (target: object, field: { value: string }, hidden = false, key = 'Escape') => hintEscape({ key, target }, hidden, field);
  // From the empty field, or the button, the panel behind must not go back too.
  assert.deepEqual(press(empty, empty), { hide: true, stop: true });
  assert.deepEqual(press(button, filled), { hide: true, stop: true });
  // With text in the field it goes as well (Firefox never empties it), and the browser does its own.
  assert.deepEqual(press(filled, filled), { hide: true, stop: false });
  // The next one, and any other key, are not the hint's.
  assert.deepEqual(press(empty, empty, true), { hide: false, stop: false });
  assert.deepEqual(press(empty, empty, false, 'a'), { hide: false, stop: false });
});

test('home search: what was typed', () => {
  assert.deepEqual(readQuery(' 38.72, -9.14 '), { kind: 'coords', lat: 38.72, lon: -9.14, inside: true });
  // The islands are on the map; Paris is not.
  const inside = (q: string) => (readQuery(q) as { inside: boolean }).inside;
  assert.deepEqual(['32.65, -16.91', '39.45, -31.13', '48.85, 2.35', '-9.14, 38.72'].map(inside), [true, true, false, false]);
  assert.deepEqual(readQuery(' PT*KLS*E281*1 '), { kind: 'words', q: 'PT*KLS*E281*1', code: true });
  assert.deepEqual(readQuery('Rua Augusta'), { kind: 'words', q: 'Rua Augusta', code: false });
});

test('home search: the exact station, a socket’s stations and the box to fit', () => {
  const one = [{ id: 'KLS-LSB-01565' }];
  assert.equal(exactStation(one, ' kls-lsb-01565 '), 'KLS-LSB-01565');
  assert.equal(exactStation(one, 'LSB-01565'), null);
  assert.equal(exactStation([...one, { id: 'X' }], 'KLS-LSB-01565'), null);
  const osm = [{ id: 'OSM-w1589934811' }];
  for (const q of ['osm-w1589934811', 'way/1589934811', 'w1589934811', 'https://www.openstreetmap.org/way/1589934811']) {
    assert.equal(exactStation(osm, q), 'OSM-w1589934811', q);
  }
  assert.equal(exactStation(osm, '1589934811'), null);
  assert.equal(exactStation(osm, 'node/1589934811'), null);
  const station = (id: string) => ({ station: { id, name: 'n', operator: { id: 'KLS', name: 'K' } } });
  assert.deepEqual(evseStations(station('A')), [{ id: 'A', name: 'n', operator: { id: 'KLS', name: 'K' } }]);
  assert.deepEqual(evseStations({ candidates: ['A', 'A', 'B'].map(station) }).map((s) => s.id), ['A', 'B']);
  assert.deepEqual(fitBox([{ lat: 41, lon: -8 }, { lat: 38, lon: -9 }, { lat: null, lon: null }, {}]), [[-9, 38], [-8, 41]]);
  assert.equal(fitBox([{}]), null);
  // A socket code's stations come without coordinates until each is asked.
  assert.deepEqual(fitBox([placed({ id: 'A' }, { municipality: 'Lisboa', lat: 38.7, lon: -9.1 })]), [[-9.1, 38.7], [-9.1, 38.7]]);
  // And with their state, for the label of one that left its source.
  const gone = placed({ id: 'A' }, { municipality: null, lat: 1, lon: 1, status: 'missing_from_nap', inServiceOnOsm: true });
  assert.deepEqual([gone.status, gone.inServiceOnOsm], ['missing_from_nap', true]);
  assert.deepEqual([1, 19, 20].map((n) => foundText(mapConfig('pt').t, n)),
    ['1 posto encontrado', '19 postos encontrados', 'Primeiros 20 postos encontrados']);
});

test('home search: a site over the results, and back one level at a time', () => {
  const results = { kind: 'results' };
  const site = (id: string) => ({ kind: 'site', id });
  const open = openSite([results], site('A'));
  assert.deepEqual(open, [results, site('A')]);
  assert.deepEqual(openSite(open, site('B')), [results, site('B')]);
  assert.deepEqual(goBack(open), [results]);
  assert.deepEqual(goBack(goBack(open)), []);
  // A site opened while a search is under way gives the search up.
  assert.deepEqual(openSite<{ kind: string; id?: string; busy?: boolean }>([{ kind: 'note', busy: true }], site('A')), [site('A')]);
});

test('Nominatim: only text, in Portugal, a second apart, and never for a search already replaced', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  const asked: URL[] = [];
  const hit = { lat: '38.7', lon: '-9.1', display_name: 'Lisboa', boundingbox: ['38.6', '38.8', '-9.3', '-9.0'] };
  const get = async (url: string) => {
    asked.push(new URL(url));
    return { ok: true, status: 200, json: async () => [hit] };
  };
  const find = (q: string, current = true) => findPlace(q, { lang: 'pt', current: () => current, get });
  assert.equal(await find('38 1000'), null);
  assert.equal(asked.length, 0);
  const place = await find('Lisboa');
  assert.deepEqual(place, readPlace(hit));
  assert.deepEqual(placeBox(place!.bbox!), [[-9.3, 38.6], [-9.0, 38.8]]);
  assert.deepEqual([asked[0].origin, asked[0].searchParams.get('countrycodes'), asked[0].searchParams.get('q')], [NOMINATIM, 'pt', 'Lisboa']);
  const second = find('Porto');
  await new Promise(setImmediate);
  t.mock.timers.tick(1099);
  await new Promise(setImmediate);
  assert.equal(asked.length, 1);
  t.mock.timers.tick(1);
  await second;
  assert.equal(asked.length, 2);
  const replaced = find('Porto', false);
  await new Promise(setImmediate);
  t.mock.timers.tick(1100);
  assert.equal(await replaced, undefined);
  assert.equal(asked.length, 2);
  assert.equal(readPlace(undefined), null);
});

test('searchUrl: sets or clears ?q= while preserving path and hash, and omits recognized coordinates', () => {
  assert.equal(searchUrl('https://olhaoposto.ocarroeletrico.com/', ' BRG-00181 '), '/?q=BRG-00181');
  assert.equal(searchUrl('https://olhaoposto.ocarroeletrico.com/en/?q=old#mapa', 'EDP-PRT-00001'), '/en/?q=EDP-PRT-00001#mapa');
  assert.equal(searchUrl('https://olhaoposto.ocarroeletrico.com/?q=BRG-00181', '   '), '/');
  assert.equal(searchUrl('https://olhaoposto.ocarroeletrico.com/?q=BRG-00181', '38.7223, -9.1393'), '/');
});

test('the game links to the install page of its Android app, in the language of the page', () => {
  for (const [lang, url] of [['pt', 'https://cabosolto.ocarroeletrico.com/android/'], ['en', 'https://cabosolto.ocarroeletrico.com/en/android/']] as const) {
    assert.ok(homePage(lang).includes(`<a class="button game-app" href="${url}"`));
  }
});
