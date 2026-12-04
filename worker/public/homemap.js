// The map of the home page (src/homemap.ts writes its markup and strings).
// Nothing here loads before the page's own load event, and MapLibre, the
// basemap style and the PMTiles reader come from public/vendor/ (copied from
// node_modules, scripts/vendor.ts). The basemap is ours, on maptiles; nothing
// talks to a third party.
import {
  FULL_Z, circlePaint, fill, isLocationSite, layerFilter, locationSummary, nearest, pins, plural, readContrast,
  readFilter, readSites, ringRadius, shownPhoto, siteFeatures, squareImage, squareLayout, squarePaint, stationSummary,
  withinView,
} from './mapsites.js';

const VENDOR = new URL('./vendor/', import.meta.url).href;
const MAINLAND = [[-9.6, 36.9], [-6.15, 42.2]];
// The country with its islands.
const LIMITS = [[-34, 28], [-3.5, 44.5]];
const LAYERS = ['site-dots', 'site-stations', 'site-locations'];
// How long a new map may take to be ready for the sites, with the page in view.
const READY_MS = 30_000;
// A request that never answers must end in the retry button too.
const FETCH_MS = 60_000;

const root = document.getElementById('mapa');
const cfg = JSON.parse(document.getElementById('map-config').textContent);
const t = cfg.t;
const $ = (s) => root.querySelector(s);
const message = $('.map-msg');
const loadButton = $('.map-load');
const panel = $('.map-panel');
const recent = $('.map-default');
const contrastButton = $('.map-contrast');

// A private window may refuse storage: the choices then last this page.
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* not kept */ } },
};
let filter = readFilter(store.get('oop-map-filter'));
let contrast = readContrast(store.get('oop-map-contrast'), matchMedia('(prefers-contrast: more)').matches);
let map = null;
/** @type {Map<string, import('./mapsites.js').Site>} */
let sites = new Map();
let chosen = null;
let asked = 0;

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'onClick') el.addEventListener('click', v);
    else if (v !== null && v !== false) el.setAttribute(k, v);
  }
  el.append(...children.filter((c) => c !== null && c !== false && c !== ''));
  return el;
}

// Names of sites come from the NAP and OpenStreetMap, in Portuguese.
const ptLang = cfg.lang === 'pt' ? null : 'pt-PT';

function applyFilter() {
  for (const b of root.querySelectorAll('[data-filter]')) b.setAttribute('aria-pressed', String(b.dataset.filter === filter));
  if (!map?.getLayer('site-dots')) return;
  map.setFilter('site-dots', layerFilter(null, filter));
  map.setFilter('site-stations', layerFilter(0, filter));
  map.setFilter('site-locations', layerFilter(1, filter));
}

function applyContrast() {
  root.classList.toggle('high-contrast', contrast);
  contrastButton.setAttribute('aria-pressed', String(contrast));
  if (!map?.getLayer('site-dots')) return;
  for (const [id, dot] of [['site-dots', true], ['site-stations', false]]) {
    for (const [k, v] of Object.entries(circlePaint(contrast, dot))) map.setPaintProperty(id, k, v);
  }
  for (const [k, v] of Object.entries(squareLayout(contrast))) map.setLayoutProperty('site-locations', k, v);
  for (const [k, v] of Object.entries(squarePaint(contrast))) map.setPaintProperty('site-locations', k, v);
  drawRing();
}

function drawRing() {
  if (!map?.getSource('chosen')) return;
  const site = chosen ? sites.get(chosen) : null;
  map.setPaintProperty('ring-outer', 'circle-stroke-color', contrast ? '#000000' : '#1F3650');
  map.getSource('chosen').setData(siteFeatures(site ? [site] : []));
  if (!site) return;
  const r = ringRadius(site, contrast);
  map.setPaintProperty('ring-inner', 'circle-radius', r);
  map.setPaintProperty('ring-outer', 'circle-radius', r + 3);
}

function state(text, button) {
  $('.map-state').hidden = text === null;
  if (text !== null) message.textContent = text;
  loadButton.hidden = !button;
  if (button) loadButton.textContent = button;
}

const element = (tag, attrs) => new Promise((ok, ko) => {
  const el = h(tag, attrs);
  el.onload = ok;
  el.onerror = () => { el.remove(); ko(new Error(tag)); };
  document.head.append(el);
});

async function libraries() {
  const [ml, bm, current] = await Promise.all([
    import(VENDOR + 'maplibre/maplibre-gl.mjs'),
    import(VENDOR + 'basemaps/basemaps.mjs'),
    fetch(cfg.tiles + '/current.json', { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(FETCH_MS) }).then((r) => {
      if (!r.ok) throw new Error('current.json ' + r.status);
      return r.json();
    }),
    element('script', { src: VENDOR + 'pmtiles/pmtiles.js' }),
    element('link', { rel: 'stylesheet', href: VENDOR + 'maplibre/maplibre-gl.css' }),
  ]);
  if (!/^[\w.-]+\.pmtiles$/.test(current?.pmtiles ?? '')) throw new Error('current.json');
  const maplibregl = ml.default ?? ml;
  maplibregl.addProtocol('pmtiles', new window.pmtiles.Protocol().tile);
  return { maplibregl, bm, url: `pmtiles://${cfg.tiles}/${current.pmtiles}` };
}

// The load under way: one that failed is left behind, and its wait for the
// sites changes nothing on the page after that (the retry button stays).
let loading = 0;

async function load() {
  const turn = ++loading;
  state(t.loading, null);
  try {
    const [libs, list] = await Promise.all([libraries(), readSites({
      get: () => fetch('/api/v1/sites', { signal: AbortSignal.timeout(FETCH_MS) }),
      wait: (ms) => new Promise((ok) => setTimeout(ok, ms)),
      live: () => turn === loading,
      preparing: () => state(t.preparing, null),
    })]);
    if (!list) return state(t.preparing, t.retry);
    sites = new Map(list.map((s) => [s[0], s]));
    await draw(libs, list);
  } catch (error) {
    loading++;
    console.error(error);
    map?.remove();
    map = null;
    state(t.failed, t.retry);
  }
}

function draw({ maplibregl, bm, url }, list) {
  map = new maplibregl.Map({
    container: $('.map-canvas'),
    style: {
      version: 8,
      glyphs: cfg.tiles + '/fonts/{fontstack}/{range}.pbf',
      sprite: cfg.tiles + '/sprites/v4/light',
      sources: {
        protomaps: {
          type: 'vector',
          url,
          attribution: '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap</a> · <a href="https://protomaps.com" target="_blank" rel="noopener">Protomaps</a>',
        },
      },
      layers: bm.layers('protomaps', bm.namedFlavor('light'), { lang: cfg.lang }),
    },
    bounds: MAINLAND,
    fitBoundsOptions: { padding: 12 },
    maxBounds: LIMITS,
    minZoom: 4,
    maxZoom: 19,
    attributionControl: { compact: true },
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    // The map sits in a page that scrolls: one finger or the wheel scroll it.
    cooperativeGestures: true,
    locale: {
      'Map.Title': t.mapName,
      'NavigationControl.ZoomIn': t.zoomIn,
      'NavigationControl.ZoomOut': t.zoomOut,
      'AttributionControl.ToggleAttribution': t.attribution,
      'CooperativeGesturesHandler.WindowsHelpText': t.gestureCtrl,
      'CooperativeGesturesHandler.MacHelpText': t.gestureCmd,
      'CooperativeGesturesHandler.MobileHelpText': t.gestureTouch,
    },
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
  map.getCanvas().setAttribute('aria-describedby', 'map-note');

  const addSites = () => {
    map.addImage('oop-square', squareImage(), { sdf: true });
    map.addSource('sites', { type: 'geojson', data: siteFeatures(list) });
    map.addSource('chosen', { type: 'geojson', data: siteFeatures([]) });
    // Sites with a photo are drawn over the others.
    const order = { 'circle-sort-key': ['get', 'ph'] };
    map.addLayer({ id: 'site-dots', type: 'circle', source: 'sites', maxzoom: FULL_Z, layout: order, paint: circlePaint(contrast, true) });
    map.addLayer({ id: 'site-stations', type: 'circle', source: 'sites', minzoom: FULL_Z, layout: order, paint: circlePaint(contrast, false) });
    map.addLayer({ id: 'site-locations', type: 'symbol', source: 'sites', minzoom: FULL_Z, layout: squareLayout(contrast), paint: squarePaint(contrast) });
    for (const [id, color] of [['ring-outer', '#1F3650'], ['ring-inner', '#FFFFFF']]) {
      map.addLayer({ id, type: 'circle', source: 'chosen', paint: { 'circle-radius': 12, 'circle-opacity': 0, 'circle-stroke-width': 3, 'circle-stroke-color': color } });
    }
    applyFilter();
    applyContrast();
    state(null);
  };
  // A map that never gets this far (or fails here) ends in load()'s catch,
  // which removes it and offers to try again.
  const ready = new Promise((ok, ko) => map.once('style.load', () => {
    try { addSites(); ok(null); } catch (error) { ko(error); }
  }));

  // A tap picks the closest site within reach of a finger (44 px across); the
  // dots of the whole country are too close for that, so less there.
  const under = (point) => {
    if (!map.getLayer('site-dots')) return null;
    const r = map.getZoom() < FULL_Z ? 10 : 22;
    const found = map.queryRenderedFeatures([[point.x - r, point.y - r], [point.x + r, point.y + r]], { layers: LAYERS });
    return nearest(found.map((f) => {
      const [id, lat, lon] = sites.get(f.properties.id);
      const { x, y } = map.project([lon, lat]);
      return { id, x, y };
    }), point);
  };
  map.on('click', (e) => { const id = under(e.point); if (id) showSite(id); });
  map.on('mousemove', (e) => { map.getCanvas().style.cursor = under(e.point) ? 'pointer' : ''; });
  return withinView(ready, READY_MS, document);
}

/** Opens a site beside the map; `center` also takes the map there. */
export function showSite(id, { center = false } = {}) {
  chosen = id;
  drawRing();
  const site = sites.get(id);
  if (center && site) map?.jumpTo({ center: [site[2], site[1]], zoom: Math.max(map.getZoom(), 15) });
  const location = isLocationSite(id);
  const kicker = h('p', { class: 'panel-kicker' }, location ? '' : t.station);
  const title = h('h3', { tabindex: '-1', lang: site?.[5] ? ptLang : null }, site?.[5] ?? (location ? t.unnamedLocation : t.unnamedStation));
  const code = h('span', { class: 'mono' }, id);
  const body = h('div', { class: 'panel-body' }, h('p', {}, t.panelLoading));
  panel.replaceChildren(
    h('div', { class: 'panel-head' },
      h('div', {}, kicker, title, code),
      h('button', { type: 'button', class: 'panel-back', onClick: closeSite }, t.back)),
    body,
  );
  recent.hidden = true;
  title.focus({ preventScroll: true });
  panel.scrollIntoView({ block: 'nearest' });
  fillPanel(id, { kicker, title, code, body }, ++asked);
}

function closeSite() {
  chosen = null;
  asked++;
  drawRing();
  const inside = panel.contains(document.activeElement);
  panel.replaceChildren();
  recent.hidden = false;
  if (inside) map?.getCanvas().focus({ preventScroll: true });
}

async function fillPanel(id, parts, turn) {
  const location = isLocationSite(id);
  const page = (location ? cfg.paths.location : cfg.paths.station) + encodeURIComponent(id);
  try {
    const res = await fetch(`/api/v1/${location ? 'locations' : 'stations'}/${encodeURIComponent(id)}`);
    if (!res.ok) throw new Error('site ' + res.status);
    const data = await res.json();
    if (turn !== asked) return;
    const level = data.level === 'hub' ? t.hub : t.area;
    parts.kicker.textContent = (location ? [level, data.municipality] : [t.station, data.operator?.name, data.municipality]).filter(Boolean).join(' · ');
    if (data.name) {
      parts.title.textContent = data.name;
      if (ptLang) parts.title.lang = ptLang;
    }
    parts.code.textContent = data.id;
    parts.body.replaceChildren(...(location ? locationParts(data) : stationParts(data)).filter(Boolean));
  } catch (error) {
    if (turn !== asked) return;
    console.error(error);
    parts.body.replaceChildren(
      h('p', {}, t.panelFailed),
      h('button', { type: 'button', class: 'button', onClick: () => showSite(id) }, t.retry),
      h('div', { class: 'panel-links' }, h('a', { href: page }, location ? t.viewLocation : t.viewStation)),
    );
  }
}

const upload = (key, id) => `${cfg.paths.upload}?${key}=${encodeURIComponent(id)}`;
const cta = (href, text) => h('a', { class: 'button panel-cta', href }, text);
const credit = (photo) => (photo.photoId ? cfg.paths.photo + encodeURIComponent(photo.photoId) : null);
const figure = (photo, name) => h('figure', { class: 'panel-photo' },
  h('img', { src: shownPhoto(photo), alt: fill(t.mainAlt, { name }), width: '1024', height: '768' }),
  h('figcaption', { class: 'panel-credit' }, photo.attribution, ...(credit(photo) ? [' · ', h('a', { href: credit(photo) }, t.creditPage)] : [])));
const empty = (title, line) => h('div', { class: 'panel-empty' }, h('strong', {}, title), line ? h('span', {}, line) : null);

function stationParts(s) {
  const n = stationSummary(s);
  const base = cfg.paths.station + encodeURIComponent(s.id);
  const sockets = n.sockets
    ? `${plural(t.sockets, n.sockets)}, ${n.socketsMissing ? plural(t.socketsMissing, n.socketsMissing) : t.allSockets}`
    : '';
  const counts = [n.photos ? plural(t.photos, n.photos) : '', sockets].filter(Boolean).join(' · ');
  return [
    s.address ? h('p', { class: 'panel-kicker', lang: ptLang }, s.address) : null,
    s.photo ? figure(s.photo, s.name ?? s.id)
      // A station only OpenStreetMap has gets no main photo.
      : empty(n.photos ? t.noMain : t.noPhotos, n.photos || s.lifecycle ? '' : t.firstMain),
    counts ? h('p', {}, counts) : null,
    cta(upload('posto', s.id), n.photos ? t.sendMore : t.sendFirst),
    h('div', { class: 'panel-links' },
      h('a', { href: base }, t.viewStation),
      n.panoramax ? h('a', { href: n.panoramax, target: '_blank', rel: 'noopener' }, t.viewPano) : null),
  ];
}

function locationParts(l) {
  const n = locationSummary(l);
  const missing = n.missing.length ? `${t.missingParts} ${n.missing.map((p) => t.parts[p]).join(', ')}` : '';
  const row = (label, href, text, name) => h('li', {}, h('span', {}, label), h('a', { href, 'aria-label': name }, text));
  const rows = n.areas.map((a) => {
    const where = a.floor ? fill(t.level, { f: a.floor }) : a.name !== l.name ? a.name : '';
    const label = [where, a.operators.join(', '), plural(t.stations, a.stations)].filter(Boolean).join(' · ');
    return row(label, upload('local', a.id), t.send, fill(t.sendTo, { name: label }));
  });
  if (n.outside.length) {
    const label = `${t.outside} · ${plural(t.stations, n.outside.length)}`;
    rows.push(n.outside.length === 1
      ? row(label, upload('posto', n.outside[0]), t.send, fill(t.sendTo, { name: label }))
      : row(label, cfg.paths.location + encodeURIComponent(l.id), t.seeStations, null));
  }
  const counts = fill(t.withPhoto, { k: n.withPhoto, n: n.stations }) + (n.areas.length ? `, ${plural(t.inAreas, n.areas.length)}` : '');
  return [
    l.photo ? figure(l.photo, l.name ?? l.id) : empty(n.ownPhotos || n.withPhoto ? t.noMain : t.noPhotos, missing),
    l.photo && missing ? h('p', {}, missing) : null,
    cta(upload('local', l.id), t.sendLocation),
    h('p', {}, counts),
    n.ownPhotos ? h('p', {}, plural(t.locationPhotos, n.ownPhotos)) : null,
    rows.length ? h('ul', { class: 'panel-rows', role: 'list' }, ...rows) : null,
    h('div', { class: 'panel-links' }, h('a', { href: cfg.paths.location + encodeURIComponent(l.id) }, t.viewLocation)),
  ];
}

for (const b of root.querySelectorAll('[data-filter]')) {
  b.addEventListener('click', () => {
    filter = b.dataset.filter;
    store.set('oop-map-filter', filter);
    applyFilter();
  });
}
contrastButton.addEventListener('click', () => {
  contrast = !contrast;
  store.set('oop-map-contrast', contrast ? '1' : '0');
  applyContrast();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && chosen) closeSite(); });
loadButton.addEventListener('click', load);
applyFilter();
applyContrast();

// After the page itself: the search and the recent photos never wait for the
// map. With data saver on, only when asked.
function start() {
  if (navigator.connection?.saveData) state(t.saveData, t.show);
  else load();
}
if (matchMedia('(scripting: enabled)').matches) {
  if (document.readyState === 'complete') start();
  else addEventListener('load', start, { once: true });
}
