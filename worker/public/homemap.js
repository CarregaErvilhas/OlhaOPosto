// The map of the home page (src/homemap.ts writes its markup and strings).
// Nothing here loads before the page's own load event, and MapLibre, the
// basemap style and the PMTiles reader come from public/vendor/ (copied from
// node_modules, scripts/vendor.ts). The basemap is ours, on maptiles; the only
// third party is Nominatim, asked when a search matches no station or location.
import {
  FULL_Z, LIMITS, LISTED, NEAR_ZOOM, answerPath, askCirclePaint, askMarkLayout, askMarkPaint, askSquareLayout, askSquarePaint, circlePaint, drawOrder, evseStations, exactStation, fill, findLocations, fitBox, foundAllText, goBack, hintEscape, isLocationSite, knownTiles, layerFilter,
  locationIdOf, locationSummary, nearest, openSite, pins, placeBox, placed, plural, readContrast, readFilter, readQuery, readSites, ringRadius,
  searchSites, searchUrl, shownPhoto, siteFeatures, squareImage, squareLayout, squarePaint, stationSummary, withinView,
} from './mapsites.js';
import { findPlace } from './nominatim.js';

const VENDOR = new URL('./vendor/', import.meta.url).href;
const MAINLAND = [[-9.6, 36.9], [-6.15, 42.2]];
const LAYERS = ['site-dots', 'site-stations', 'site-locations'];
// The sites with questions, drawn again over the others: the ring and, on top of
// it, the site itself. Each with the kind of site it shows (layerFilter). Not in
// high contrast, which has its own marks.
const ASK_LAYERS = [
  ['ask-dots', null], ['ask-dot-sites', null],
  ['ask-stations', 0], ['ask-station-sites', 0],
  ['ask-locations', 1], ['ask-location-sites', 1],
];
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
const nearButton = $('.map-near');
const nearStatus = $('.map-near-status');
const peek = $('.map-peek');

// A private window may refuse storage: the choices then last this page.
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* not kept */ } },
};
let filter = readFilter(store.get('oop-map-filter'));
let contrast = readContrast(store.get('oop-map-contrast'), matchMedia('(prefers-contrast: more)').matches);
let map = null;
/** @type {'idle' | 'loading' | 'ready' | 'failed'} */
let mapState = 'idle';
/** @type {Map<string, import('./mapsites.js').Site>} */
let sites = new Map();
/** The views over the recent photos (openSite, mapsites.js).
 * @type {any[]} */
let trail = [];
/** A search typed while the map was still loading. */
let queued = null;
/** Whether the queued search came from user submission (allowed to ask Nominatim). */
let queuedAllowPlace = true;
/** Coordinates from «Perto de mim» waiting for the map to finish loading. */
let pendingNear = null;
/** Increments on each map navigation intent so stale geolocation results are ignored. */
let navGen = 0;
// Counts what the side column was asked to show: a late answer says nothing.
let asked = 0;
const top = () => trail.at(-1) ?? null;
const openedSite = () => (top()?.kind === 'site' ? top() : null);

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
  for (const [id, loc] of ASK_LAYERS) map.setFilter(id, layerFilter(loc, filter, true));
  for (const id of ['ask-dot-marks', 'ask-marks']) map.setFilter(id, layerFilter(null, filter, true));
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
  for (const [id] of ASK_LAYERS) map.setLayoutProperty(id, 'visibility', contrast ? 'none' : 'visible');
  for (const id of ['ask-dot-marks', 'ask-marks']) map.setLayoutProperty(id, 'visibility', contrast ? 'visible' : 'none');
  drawRing();
}

function drawRing() {
  if (!map?.getSource('chosen')) return;
  const open = openedSite();
  // A station inside a location has no point of its own: the location's.
  const site = open ? sites.get(open.id) ?? sites.get(open.within) : null;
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
  maplibregl.addProtocol('pmtiles', knownTiles(new window.pmtiles.Protocol().tile,
    (tile) => new maplibregl.AJAXError(404, 'Not Found', tile, new Blob())));
  return { maplibregl, bm, url: `pmtiles://${cfg.tiles}/${current.pmtiles}` };
}

// The load under way: one that failed is left behind, and its wait for the
// sites changes nothing on the page after that (the retry button stays).
let loading = 0;

/** The map will not come: a search that waited for it goes to its page. */
function giveUp() {
  mapState = 'failed';
  if (queued !== null) leave(queued);
}

const searchForm = () => document.querySelector('form[role="search"]');

/** Sends the page's own search form to the search page, leaving nothing under
 * way behind. submit() skips the submit event, which would bring it back here. */
function leave(q) {
  queued = null;
  trail = [];
  render();
  const form = searchForm();
  form.elements.q.value = q;
  form.submit();
}

async function load() {
  const turn = ++loading;
  mapState = 'loading';
  state(t.loading, null);
  try {
    const [libs, list] = await Promise.all([libraries(), readSites({
      get: () => fetch('/api/v1/sites', { signal: AbortSignal.timeout(FETCH_MS) }),
      wait: (ms) => new Promise((ok) => setTimeout(ok, ms)),
      live: () => turn === loading,
      preparing: () => state(t.preparing, null),
    })]);
    if (!list) {
      state(t.preparing, t.retry);
      return giveUp();
    }
    sites = new Map(list.map((s) => [s[0], s]));
    await draw(libs, list);
  } catch (error) {
    loading++;
    console.error(error);
    map?.remove();
    map = null;
    state(t.failed, t.retry);
    giveUp();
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
          // The file only has the tiles that touch Portugal. The others are
          // drawn from a wider tile it does have (knownTiles), in all of the
          // map's area and not just the file's own bounds.
          sparse: true,
          bounds: LIMITS.flat(),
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
    const order = { 'circle-sort-key': drawOrder };
    map.addLayer({ id: 'site-dots', type: 'circle', source: 'sites', maxzoom: FULL_Z, layout: order, paint: circlePaint(contrast, true) });
    map.addLayer({ id: 'site-stations', type: 'circle', source: 'sites', minzoom: FULL_Z, layout: order, paint: circlePaint(contrast, false) });
    map.addLayer({ id: 'site-locations', type: 'symbol', source: 'sites', minzoom: FULL_Z, layout: squareLayout(contrast), paint: squarePaint(contrast) });
    // Over every other site: under them, the neighbours hide the rings in the
    // cities. They are few, and the site on top still says if it has photos.
    map.addLayer({ id: 'ask-dots', type: 'circle', source: 'sites', maxzoom: FULL_Z, paint: askCirclePaint(true) });
    map.addLayer({ id: 'ask-dot-sites', type: 'circle', source: 'sites', maxzoom: FULL_Z, layout: order, paint: circlePaint(false, true) });
    map.addLayer({ id: 'ask-stations', type: 'circle', source: 'sites', minzoom: FULL_Z, paint: askCirclePaint(false) });
    map.addLayer({ id: 'ask-station-sites', type: 'circle', source: 'sites', minzoom: FULL_Z, layout: order, paint: circlePaint(false, false) });
    map.addLayer({ id: 'ask-locations', type: 'symbol', source: 'sites', minzoom: FULL_Z, layout: askSquareLayout(), paint: askSquarePaint });
    map.addLayer({ id: 'ask-location-sites', type: 'symbol', source: 'sites', minzoom: FULL_Z, layout: squareLayout(false), paint: squarePaint(false) });
    for (const [id, color] of [['ring-outer', '#1F3650'], ['ring-inner', '#FFFFFF']]) {
      map.addLayer({ id, type: 'circle', source: 'chosen', paint: { 'circle-radius': 12, 'circle-opacity': 0, 'circle-stroke-width': 3, 'circle-stroke-color': color } });
    }
    // Over the chosen site's ring too.
    map.addLayer({ id: 'ask-dot-marks', type: 'symbol', source: 'sites', maxzoom: FULL_Z, layout: askMarkLayout(true), paint: askMarkPaint });
    map.addLayer({ id: 'ask-marks', type: 'symbol', source: 'sites', minzoom: FULL_Z, layout: askMarkLayout(false), paint: askMarkPaint });
    applyFilter();
    applyContrast();
    state(null);
    mapState = 'ready';
    if (pendingNear) {
      const target = pendingNear;
      pendingNear = null;
      const open = openedSite();
      if (open) open.center = false;
      map.jumpTo({ center: target, zoom: NEAR_ZOOM });
    } else {
      centre();
    }
    const q = queued;
    const allowPlace = queuedAllowPlace;
    queued = null;
    queuedAllowPlace = true;
    if (q !== null) search(q, { allowPlace });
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

const showMap = () => $('.map-box').scrollIntoView({ block: 'nearest' });

/** Takes the map to the open site when asked to, once it can: when the map is
 * ready and where the site is is known. */
function centre() {
  const open = openedSite();
  if (!open?.center || mapState !== 'ready') return;
  const site = sites.get(open.id);
  const at = site ? [site[2], site[1]] : open.at;
  if (!at) return;
  open.center = false;
  map.jumpTo({ center: at, zoom: Math.max(map.getZoom(), NEAR_ZOOM) });
}

/** Opens a site beside the map; `center` also takes the map there, and asks
 * for the map when it is not there. `opener` gets the focus back. */
export function showSite(id, { center = false, opener = null } = {}) {
  queued = null;
  pendingNear = null;
  navGen++;
  trail = openSite(trail, { kind: 'site', id, center, opener, within: null, at: null });
  if (center && (mapState === 'idle' || mapState === 'failed')) load();
  render();
  drawRing();
  centre();
  const title = panel.querySelector('h3');
  title.focus({ preventScroll: true });
  if (center) showMap();
  else panel.scrollIntoView({ block: 'nearest' });
}

const head = (kicker, title, code) => h('div', { class: 'panel-head' },
  h('div', {}, kicker, title, code),
  h('button', { type: 'button', class: 'panel-back', onClick: back }, trail.length > 1 ? t.backResults : t.back));

function siteView({ id }) {
  const site = sites.get(id);
  const location = isLocationSite(id);
  const kicker = h('p', { class: 'panel-kicker' }, location ? '' : t.station);
  const title = h('h3', { tabindex: '-1', lang: site?.[5] ? ptLang : null }, site?.[5] ?? (location ? t.unnamedLocation : t.unnamedStation));
  const code = h('span', { class: 'mono' }, id);
  const body = h('div', { class: 'panel-body' }, h('p', {}, t.panelLoading));
  panel.replaceChildren(head(kicker, title, code), body);
  fillPanel(top(), { kicker, title, code, body }, asked);
}

// It left its source and OSM does not have it in service. No status: a site of
// the map file, in light mode.
const isGone = (s) => !!s.status && s.status !== 'active' && !s.inServiceOnOsm;
// What a station is, when it is not one to charge at.
const stateOf = (s) => (s.removedOnOsm ? t.removed : isGone(s) ? t.gone
  : { construction: t.underConstruction, unconfirmed: t.unconfirmed }[s.lifecycle] ?? null);

// A lead (CNF-…) is Alexandre Moleiro's work: its name and link go beside it
// (Docs/licenca.md), also where the station's API answer is not at hand.
const leadCredit = (id) => (id.startsWith('CNF-') && cfg.leads
  ? h('p', { class: 'hint' }, h('a', { href: cfg.leads.url, target: '_blank', rel: 'noopener' }, fill(t.notesFrom, cfg.leads))) : null);

const searchPage = (q) => `${cfg.paths.search}?q=${encodeURIComponent(q)}`;
const searchLink = (q, text) => h('div', { class: 'panel-links' }, h('a', { href: searchPage(q) }, text));

/** What a search found: the locations and stations listed, or a line about the place. */
function searchView({ q, text, rows, places = [] }) {
  const title = h('h3', { tabindex: '-1' }, text);
  // A location says so first, with its level and how many stations it has.
  const place = (r) => {
    const kicker = [t.locationResult, r.id.startsWith('HUB-') ? t.hub : t.area, plural(t.stations, r.stations)].join(' · ');
    const button = h('button', { type: 'button', class: 'map-result', 'data-id': r.id, onClick: () => showSite(r.id, { center: true }) },
      h('span', { class: 'panel-kicker' }, kicker),
      h('strong', { lang: r.name ? ptLang : null }, r.name ?? t.unnamedLocation),
      h('span', { class: 'mono' }, r.id));
    return h('li', {}, button);
  };
  const row = (r) => {
    const meta = [r.operator?.name, r.municipality].filter(Boolean).join(' · ');
    const button = h('button', { type: 'button', class: 'map-result', 'data-id': r.id, onClick: () => showSite(r.id, { center: true }) },
      h('strong', { lang: r.name ? ptLang : null }, r.name ?? t.unnamedStation),
      stateOf(r) ? h('span', { class: 'panel-kicker' }, stateOf(r)) : null,
      meta ? h('span', { class: 'panel-kicker', lang: ptLang }, meta) : null,
      h('span', { class: 'mono' }, r.id));
    return h('li', {}, button, leadCredit(r.id));
  };
  panel.replaceChildren(...[
    head(null, title, null),
    rows ? h('ul', { class: 'map-results', role: 'list' }, ...places.map(place), ...rows.map(row)) : null,
    searchLink(q, rows ? t.allResults : t.openSearch),
  ].filter(Boolean));
}

function updatePeek(view) {
  if (!peek) return;
  if (!view || view.kind !== 'site') {
    peek.hidden = true;
    peek.replaceChildren();
    return;
  }
  const site = sites.get(view.id);
  const location = isLocationSite(view.id);
  const title = site?.[5] ?? view.id;
  const href = upload(location ? 'local' : 'posto', view.id);
  const jump = h('button', {
    type: 'button',
    class: 'button secondary compact',
    onClick: () => {
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      panel.scrollIntoView({ behavior: still ? 'instant' : 'smooth', block: 'start' });
      panel.querySelector('h3')?.focus({ preventScroll: true });
    },
  }, t.seePanel);
  peek.replaceChildren(
    h('div', { class: 'map-peek-info' },
      h('strong', { lang: site?.[5] ? ptLang : null }, title),
      h('span', { class: 'mono' }, view.id)),
    h('div', { class: 'map-peek-actions' },
      jump,
      h('a', { class: 'button compact', href }, t.send)),
  );
  peek.hidden = false;
}

function render() {
  asked++;
  const view = top();
  recent.hidden = view !== null;
  updatePeek(view);
  if (!view) panel.replaceChildren();
  else if (view.kind === 'site') siteView(view);
  else searchView(view);
}

/** One level back: from a site to the search's outcome, from that to the recent
 * photos. Gives up a search still under way. */
function back() {
  if (!trail.length) return;
  queued = null;
  const closed = top();
  const inside = panel.contains(document.activeElement);
  trail = goBack(trail);
  render();
  drawRing();
  if (!inside) return;
  const from = top()
    ? panel.querySelector(`[data-id="${CSS.escape(closed.id ?? '')}"]`) ?? panel.querySelector('h3')
    : closed.opener?.isConnected ? closed.opener : map?.getCanvas();
  from?.focus({ preventScroll: true });
}

/** Shows what a search found in place of whatever was open. */
function outcome(view) {
  trail = [view];
  render();
  drawRing();
  if (view.busy) return;
  panel.querySelector('h3').focus({ preventScroll: true });
  showMap();
}

function listStations(q, rows, places = []) {
  const box = fitBox([...places, ...rows]);
  if (box) map.fitBounds(box, { padding: 40, maxZoom: NEAR_ZOOM, animate: false });
  outcome({ kind: 'results', q, rows, places, text: foundAllText(t, rows.length, places.length) });
}

/** The home page search on the map: coordinates, then a location's code,
 * our stations and the locations on the map, a socket's code, and only then a
 * place of that name (Nominatim). */
async function search(input, { allowPlace = true } = {}) {
  pendingNear = null;
  navGen++;
  const read = readQuery(input);
  const note = (text) => outcome({ kind: 'note', q: input, text });
  if (read.kind === 'coords') {
    if (!read.inside) return note(t.outsideMap);
    trail = [];
    render();
    drawRing();
    map.jumpTo({ center: [read.lon, read.lat], zoom: NEAR_ZOOM });
    map.getCanvas().focus({ preventScroll: true });
    return showMap();
  }
  const { q, code } = read;
  const locId = locationIdOf(q);
  if (locId) {
    // A station area inside a hub has no point of its own: its page, through
    // the search page's redirect.
    if (!sites.has(locId)) return leave(q);
    trail = [];
    return showSite(locId, { center: true });
  }
  outcome({ kind: 'note', q, text: t.searching, busy: true });
  const turn = asked;
  const get = (path) => fetch(path, { signal: AbortSignal.timeout(FETCH_MS) });
  try {
    const res = await get(`/api/v1/stations?q=${encodeURIComponent(q)}&limit=${LISTED}`);
    if (res.status === 503 && sites.size) {
      // D1 unavailable (light mode): search loaded R2 map sites client-side,
      // and fall through to Nominatim if nothing matches.
      if (turn !== asked) return;
      // Locations as in the normal search, apart and marked; stations from the rest.
      const places = findLocations(sites.values(), q);
      const local = searchSites([...sites.values()].filter((s) => !isLocationSite(s[0])), q, LISTED);
      const exact = places.length ? null : exactStation(local, q);
      if (exact) {
        trail = [];
        return showSite(exact, { center: true });
      }
      if (local.length || places.length) return listStations(q, local, places);
    } else {
      if (!res.ok) throw new Error('search ' + res.status);
      const { results } = await res.json();
      if (turn !== asked) return;
      // Locations from the sites already loaded: no request, no D1 read.
      const places = findLocations(sites.values(), q);
      const exact = places.length ? null : exactStation(results, q);
      if (exact) {
        trail = [];
        return showSite(exact, { center: true });
      }
      if (results.length || places.length) return listStations(q, results, places);
      if (code) {
        const evse = await get(`/api/v1/evses/${encodeURIComponent(q)}`);
        // 300: the same code on several sockets.
        if (evse.status === 200 || evse.status === 300) {
          const found = evseStations(await evse.json());
          if (turn !== asked) return;
          if (found.length > 1) {
            // The answer has no coordinates: each station says where it is.
            const rows = await Promise.all(found.slice(0, LISTED).map((row) => get(`/api/v1/stations/${encodeURIComponent(row.id)}`)
              .then(async (r) => (r.ok ? placed(row, await r.json()) : row))
              .catch(() => row)));
            if (turn !== asked) return;
            return listStations(q, rows);
          }
          trail = [];
          return showSite(found[0].id, { center: true });
        }
        if (evse.status !== 404) throw new Error('evse ' + evse.status);
        if (turn !== asked) return;
      }
    }
  } catch (error) {
    // Our own search failed: its page says what it can.
    if (turn !== asked) return;
    console.error(error);
    return leave(q);
  }
  if (!allowPlace) return note(t.noStationFound);
  try {
    const place = await findPlace(q, { lang: cfg.lang, current: () => turn === asked });
    if (place === undefined || turn !== asked) return;
    if (!place) return note(t.nothing);
    if (place.bbox) map.fitBounds(placeBox(place.bbox), { padding: 24, maxZoom: 17, animate: false });
    else map.jumpTo({ center: [place.lon, place.lat], zoom: NEAR_ZOOM });
    note(fill(t.placeShown, { name: place.name }));
  } catch (error) {
    if (turn !== asked) return;
    console.error(error);
    note(t.placeFailed);
  }
}

async function fillPanel(view, parts, turn) {
  const { id } = view;
  const location = isLocationSite(id);
  const page = (location ? cfg.paths.location : cfg.paths.station) + encodeURIComponent(id);
  try {
    const res = await fetch(`/api/v1/${location ? 'locations' : 'stations'}/${encodeURIComponent(id)}`);
    if (res.status === 503 && sites.has(id)) {
      // D1 unavailable (light mode): render what R2 sites.json and pictures.*
      // already provide with zero database queries.
      if (turn !== asked) return;
      // Read the body before building the photo: its error listener needs the figure in the panel.
      const quota = await res.json().then((b) => b && b.error === 'db_quota_exceeded', () => false);
      if (turn !== asked) return;
      const site = sites.get(id);
      const name = site[5] ?? (location ? t.unnamedLocation : t.unnamedStation);
      parts.kicker.textContent = location ? [t.hub, plural(t.stations, site[3])].join(' · ') : stateOf({ lifecycle: site[6] }) ?? t.station;
      const items = [];
      if (site[6] === 'unconfirmed') items.push(h('p', { class: 'notice' }, t.unconfirmedNotice));
      if (leadCredit(id)) items.push(leadCredit(id));
      if (site[4] && cfg.pictures) {
        const staticBase = `${cfg.pictures}/${encodeURIComponent(id)}`;
        const img = h('img', { src: `${staticBase}.jpg`, alt: fill(t.mainAlt, { name }), width: '1024', height: '768' });
        const fig = h('figure', { class: 'panel-photo' },
          img,
          h('figcaption', { class: 'panel-credit' }, h('a', { href: `${staticBase}.jpg`, target: '_blank', rel: 'noopener' }, t.staticPhoto)));
        // A hub's map dot may be marked as having photos through one of its
        // stations rather than its own overview photo: hide cleanly on 404.
        img.addEventListener('error', () => fig.replaceWith(empty(t.noMain, '')));
        items.push(fig);
      } else {
        items.push(empty(t.noPhotos, ''));
      }
      items.push(
        h('p', { class: 'hint' }, quota ? t.panelLight : t.panelDown),
        h('button', { type: 'button', class: 'button secondary', onClick: () => showSite(id, { center: view.center, opener: view.opener }) }, t.retry),
      );
      parts.body.replaceChildren(...items);
      return;
    }
    if (!res.ok) throw new Error('site ' + res.status);
    const data = await res.json();
    if (turn !== asked) return;
    if (!location) {
      view.within = data.location?.id ?? null;
      view.at = Number.isFinite(data.lat) && Number.isFinite(data.lon) ? [data.lon, data.lat] : null;
      drawRing();
      centre();
    }
    const level = data.level === 'hub' ? t.hub : t.area;
    const stationKind = stateOf(data) ?? t.station;
    parts.kicker.textContent = (location ? [level, data.municipality] : [stationKind, data.operator?.name, data.municipality]).filter(Boolean).join(' · ');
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
      h('button', { type: 'button', class: 'button', onClick: () => showSite(id, { center: view.center, opener: view.opener }) }, t.retry),
      h('div', { class: 'panel-links' }, h('a', { href: page }, location ? t.viewLocation : t.viewStation)),
    );
  }
}

const upload = (key, id) => `${cfg.paths.upload}?${key}=${encodeURIComponent(id)}`;
const cta = (href, text) => h('a', { class: 'button panel-cta', href }, text);
// Beside the one that sends a photo: a site may want both.
const answer = (id, asks) => {
  const href = answerPath(id, asks, cfg.paths);
  return href ? h('a', { class: 'button panel-cta answer', href }, t.answer) : null;
};
const actions = (...links) => h('div', { class: 'panel-actions' }, ...links);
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
    isGone(s) ? h('p', { class: 'notice' }, t.goneNotice)
      : s.lifecycle === 'unconfirmed' ? h('p', { class: 'notice' }, t.unconfirmedNotice) : null,
    ...(s.notes ?? []).map((n) => h('p', { lang: ptLang }, n)),
    s.sourceCredit
      ? h('p', { class: 'hint' }, h('a', { href: s.sourceCredit.url, target: '_blank', rel: 'noopener' }, fill(t.notesFrom, s.sourceCredit))) : null,
    s.photo ? figure(s.photo, s.name ?? s.id)
      : empty(n.photos ? t.noMain : t.noPhotos, n.photos ? '' : t.firstMain),
    counts ? h('p', {}, counts) : null,
    actions(cta(upload('posto', s.id), n.photos ? t.sendMore : t.sendFirst), answer(s.id, s.questions?.length ? [s.id] : [])),
    h('div', { class: 'panel-links' },
      h('a', { href: base }, t.viewStation),
      n.panoramax ? h('a', { href: `${n.panoramax}&lang=${cfg.lang}`, target: '_blank', rel: 'noopener' }, t.viewPano) : null),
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
    actions(cta(upload('local', l.id), t.sendLocation), answer(l.id, l.answerAt)),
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
if (nearButton && navigator.geolocation) {
  nearButton.hidden = false;
  nearButton.addEventListener('click', () => {
    const gen = ++navGen;
    nearButton.disabled = true;
    if (nearStatus) nearStatus.textContent = t.locating;
    // Given up now, not when the position arrives: an older search answering
    // first would open its station and cancel this one.
    queued = null;
    if (top()?.busy) {
      trail = [];
      render();
      drawRing();
    }
    navigator.geolocation.getCurrentPosition(
      (p) => {
        nearButton.disabled = false;
        if (gen !== navGen) return;
        const { latitude: lat, longitude: lon } = p.coords;
        const [[minLon, minLat], [maxLon, maxLat]] = LIMITS;
        if (lat < minLat || lat > maxLat || lon < minLon || lon > maxLon) {
          if (nearStatus) nearStatus.textContent = t.outsideMap;
          return;
        }
        if (nearStatus) nearStatus.textContent = '';
        const open = openedSite();
        if (open) open.center = false;
        if (map && mapState === 'ready') {
          pendingNear = null;
          map.jumpTo({ center: [lon, lat], zoom: NEAR_ZOOM });
          showMap();
        } else {
          pendingNear = [lon, lat];
          if (mapState === 'idle' || mapState === 'failed') load();
          showMap();
        }
      },
      () => {
        nearButton.disabled = false;
        if (gen !== navGen) return;
        if (nearStatus) nearStatus.textContent = t.locateFailed;
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  });
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented || !trail.length) return;
  // In a filled search field, Escape empties it.
  if (e.target instanceof HTMLInputElement && e.target.value) return;
  back();
});
loadButton.addEventListener('click', load);
applyFilter();
applyContrast();

// After the page itself: the search and the recent photos never wait for the
// map. With data saver on, only when asked.
function start() {
  if (mapState !== 'idle') return;
  if (navigator.connection?.saveData) state(t.saveData, t.show);
  else load();
}

// With the map there, or on its way, the page's search moves it; otherwise the
// form goes to the search page as it always does.
function searchOnMap() {
  const form = searchForm();
  // The first Escape puts the hint away, from the field or the button. In a
  // filled field the browser may empty it too (Firefox does not); otherwise that
  // Escape ends here, and the next one goes back in the panel as it always does.
  form.addEventListener('keydown', (e) => {
    const { hide, stop } = hintEscape(e, form.classList.contains('hint-off'), form.elements.q);
    if (hide) form.classList.add('hint-off');
    if (stop) e.preventDefault();
  });
  form.addEventListener('focusout', (e) => {
    if (!form.contains(e.relatedTarget)) form.classList.remove('hint-off');
  });
  const initial = new URLSearchParams(location.search).get('q')?.trim() ?? '';
  if (initial) {
    form.elements.q.value = initial;
    queued = initial;
    queuedAllowPlace = false;
    const saveData = Boolean(navigator.connection?.saveData);
    outcome({ kind: 'note', q: initial, text: saveData ? t.waitingMap : t.searching, busy: !saveData });
  }
  form.addEventListener('submit', (e) => {
    if (mapState !== 'loading' && mapState !== 'ready') return;
    e.preventDefault();
    // Newer than a «near me» still locating, even while the map loads.
    navGen++;
    pendingNear = null;
    const q = form.elements.q.value.trim();
    history.replaceState(null, '', searchUrl(location.href, q));
    if (!q) {
      queued = null;
      queuedAllowPlace = true;
      asked++;
      trail = [];
      render();
      drawRing();
      return;
    }
    if (mapState === 'ready') return search(q);
    outcome({ kind: 'note', q, text: t.searching, busy: true });
    queued = q;
    queuedAllowPlace = true;
    showMap();
  });
}

/** «No mapa» on each of the recent photos, only where there is a map. */
function recentButtons() {
  for (const item of recent.querySelectorAll('.recent > ul > li')) {
    const id = item.querySelector('a.mono')?.textContent;
    if (!id) continue;
    const button = h('button', { type: 'button', class: 'panel-back on-map', 'aria-label': `${t.onMap}: ${id}` }, t.onMap);
    button.addEventListener('click', () => showSite(id, { center: true, opener: button }));
    item.append(button);
  }
}

if (matchMedia('(scripting: enabled)').matches) {
  searchOnMap();
  recentButtons();
  if (document.readyState === 'complete') start();
  else addEventListener('load', start, { once: true });
}
