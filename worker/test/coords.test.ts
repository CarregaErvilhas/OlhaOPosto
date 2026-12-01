import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseCoords } from '../public/coords.js';

const near = (got: { lat: number, lon: number } | null, lat: number, lon: number) => {
  assert.ok(got, 'parsed');
  assert.ok(Math.abs(got.lat - lat) < 1e-4 && Math.abs(got.lon - lon) < 1e-4, JSON.stringify(got));
};

test('parseCoords: decimal pairs, dot or comma decimals', () => {
  near(parseCoords('38.72, -9.14'), 38.72, -9.14);
  near(parseCoords('38.72 -9.14'), 38.72, -9.14);
  near(parseCoords('38.72;-9.14'), 38.72, -9.14);
  near(parseCoords('38,72 -9,14'), 38.72, -9.14);
  near(parseCoords('  41.1496,-8.6109 '), 41.1496, -8.6109);
});

test('parseCoords: DMS and degrees-minutes with hemispheres', () => {
  near(parseCoords('38°43\'12"N 9°8\'24"W'), 38.72, -9.14);
  near(parseCoords('38°43′12″N, 9°08′24″O'), 38.72, -9.14);
  near(parseCoords('N 38 43.2 W 9 8.4'), 38.72, -9.14);
  near(parseCoords('9°8\'24"W 38°43\'12"N'), 38.72, -9.14);
});

test('parseCoords: place names and nonsense are not coordinates', () => {
  for (const s of ['Lisboa', 'Rua Augusta 10', 'Avenida 5 de Outubro, 120', '', '91, 10', '38.7', 'N 38 W 9 extra', '38°75\'N 9°W']) {
    assert.equal(parseCoords(s), null, s);
  }
});
