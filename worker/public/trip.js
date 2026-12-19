// @ts-check
// The trip page (src/trip.ts): the group's form and engine, with our own list
// of sites and the place search the maps use.
import { findPlace } from './nominatim.js';
import { mount } from './volta-ui.js';

const root = document.getElementById('volta');
if (root) {
  mount(root, {
    lang: document.documentElement.lang.startsWith('en') ? 'en' : 'pt',
    sitesUrl: '/api/v1/sites',
    geocode: (/** @type {string} */ text, /** @type {string} */ lang) => findPlace(text, { lang, current: () => true }),
  });
  // The language link keeps the trip.
  const keep = () => {
    for (const a of document.querySelectorAll('header a[hreflang]')) {
      if (a instanceof HTMLAnchorElement) a.hash = location.hash;
    }
  };
  document.addEventListener('pointerdown', keep, true);
  document.addEventListener('focusin', keep);
}
