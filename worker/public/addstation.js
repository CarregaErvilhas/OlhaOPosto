// @ts-check
// The add-station page (src/addstation.ts): a Leaflet map with a pin and the
// place search we share with the upload page. The coordinates never leave the
// browser except as the form's lat/lon, and a place name only goes to
// Nominatim when the person submits it.

import { findPlace } from './nominatim.js';
import { parseCoords } from './coords.js';

const msg = JSON.parse(document.getElementById('add-station-msg')?.textContent || '{}');
const M = /** @type {Record<string, string>} */ (msg);
const PT_CENTER = /** @type {[number, number]} */ ([39.5, -8.0]);

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const latInput = /** @type {HTMLInputElement} */ ($('station-lat'));
const lonInput = /** @type {HTMLInputElement} */ ($('station-lon'));
const placeInput = /** @type {HTMLInputElement} */ ($('place-q'));
const placeButton = $('place-go');
const status = $('map-status');
const pinAt = $('pin-at');
const form = /** @type {HTMLFormElement} */ ($('add-station-form'));

const say = (/** @type {string} */ text) => { status.textContent = text; };

function el(/** @type {string} */ tag, /** @type {Record<string, string>} */ attrs) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

function loadLeaflet() {
  if (/** @type {any} */ (window).L) return Promise.resolve(/** @type {any} */ (window).L);
  document.head.append(el('link', { rel: 'stylesheet', href: '/vendor/leaflet/leaflet.css' }));
  return new Promise((ok, fail) => {
    const s = el('script', { src: '/vendor/leaflet/leaflet.js' });
    s.onload = () => ok(/** @type {any} */ (window).L);
    s.onerror = () => fail(new Error('leaflet'));
    document.head.append(s);
  });
}

const hasPin = () => latInput.value !== '' && lonInput.value !== '';

say(M.loading);
loadLeaflet().then((L) => {
  const start = hasPin()
    ? /** @type {[number, number]} */ ([Number(latInput.value), Number(lonInput.value)])
    : PT_CENTER;
  const map = L.map('add-map', { zoomControl: true }).setView(start, hasPin() ? 17 : 7);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);

  /** @type {any} */
  let marker = null;
  // A pin the person placed or dragged after a search started wins over the
  // search's late answer.
  let selection = 0;
  // A DivIcon, not Leaflet's default marker: its icon images are not vendored
  // (worker/scripts/vendor.ts), and the pin is our own drawing anyway.
  const pin = L.divIcon({
    className: 'station-pin',
    html: '<svg viewBox="0 0 24 32" width="24" height="32" aria-hidden="true"><path d="M12 1C5.9 1 1 5.9 1 12c0 8.2 11 19 11 19s11-10.8 11-19c0-6.1-4.9-11-11-11z" fill="#F2B33D" stroke="#1F3650" stroke-width="1.5"/><circle cx="12" cy="12" r="4.5" fill="#1F3650"/></svg>',
    iconSize: [24, 32],
    iconAnchor: [12, 32],
  });
  function place(/** @type {number} */ lat, /** @type {number} */ lon, /** @type {boolean} */ recenter) {
    latInput.value = lat.toFixed(6);
    lonInput.value = lon.toFixed(6);
    pinAt.textContent = `${M.pinAt} ${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    if (!marker) {
      marker = L.marker([lat, lon], { draggable: true, icon: pin }).addTo(map);
      marker.on('dragend', () => {
        const p = marker.getLatLng();
        selection++;
        latInput.value = p.lat.toFixed(6);
        lonInput.value = p.lng.toFixed(6);
        pinAt.textContent = `${M.pinAt} ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;
      });
    } else {
      marker.setLatLng([lat, lon]);
    }
    if (recenter) map.setView([lat, lon], Math.max(map.getZoom(), 16));
  }
  if (hasPin()) place(Number(latInput.value), Number(lonInput.value), false);
  map.on('click', (/** @type {any} */ e) => {
    selection++;
    place(e.latlng.lat, e.latlng.lng, false);
    say('');
  });

  let asking = false;
  async function searchPlace() {
    const q = placeInput.value.trim();
    if (!q || asking) return;
    const coords = parseCoords(q);
    if (coords) {
      place(coords.lat, coords.lon, true);
      say('');
      return;
    }
    asking = true;
    const gen = ++selection;
    placeButton.setAttribute('disabled', '');
    say(M.searching);
    try {
      const hit = await findPlace(q, { lang: M.lang, current: () => gen === selection });
      // A pin placed or dragged meanwhile wins: drop the answer.
      if (gen !== selection) {
        say('');
        return;
      }
      if (hit) {
        place(hit.lat, hit.lon, true);
        say('');
      } else {
        say(M.notFound);
      }
    } catch {
      say(M.placeFailed);
    } finally {
      asking = false;
      placeButton.removeAttribute('disabled');
    }
  }
  placeButton.addEventListener('click', searchPlace);
  placeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      searchPlace();
    }
  });

  form.addEventListener('submit', (e) => {
    if (hasPin()) return;
    e.preventDefault();
    say(M.noCoords);
  });
  say('');
}).catch(() => say(M.failed));
