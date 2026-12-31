// The place a photo goes to on the upload page (public/place.js, public/queue.js).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { byDistance, carrierFor, metresBetween, placeQuery, publishedPhotos, rounded } from '../public/place.js';
import { locationPageHref } from '../public/queue.js';
import { distanceM } from '../src/types.ts';

test('metresBetween agrees with the Worker', () => {
  const a = { lat: 38.7223, lon: -9.1393 };
  const b = { lat: 38.7302, lon: -9.1501 };
  assert.ok(Math.abs(metresBetween(a, b) - distanceM(a.lat, a.lon, b.lat, b.lon)) < 1);
  assert.equal(metresBetween(a, a), 0);
});

test('byDistance: nearest first, a location as far as its nearest station; no position keeps the order', () => {
  const at = { lat: 38.7, lon: -9.1 };
  const rows = [
    { id: 'far', lat: 38.71, lon: -9.1 },
    // The middle of a large hub is far, one of its stations is not.
    { id: 'hub', lat: 38.72, lon: -9.1, nearest: { lat: 38.701, lon: -9.1 } },
  ];
  const sorted = byDistance(rows, at);
  assert.deepEqual(sorted.map((r) => r.id), ['hub', 'far']);
  assert.ok(Math.abs(sorted[0].d! - 111) < 2);
  assert.deepEqual(byDistance(rows, null).map((r) => [r.id, r.d]), [['far', null], ['hub', null]]);
});

test('rounded: a position leaves the device with three decimals, never exact', () => {
  assert.equal(rounded({ lat: 38.722349, lon: -9.139312 }), 'lat=38.722&lon=-9.139');
});

test('placeQuery: the same links as the station and location pages', () => {
  assert.equal(placeQuery(null), '');
  assert.equal(placeQuery({ kind: 'new' }), '');
  assert.equal(placeQuery({ kind: 'station', id: 'EZC-AMD-00051' }), 'posto=EZC-AMD-00051');
  assert.equal(placeQuery({ kind: 'station', id: 'EZC-AMD-00051' }, 'PTEZCEAMD000511'), 'posto=EZC-AMD-00051&tomada=PTEZCEAMD000511');
  assert.equal(placeQuery({ kind: 'location', id: 'HUB-w100' }, 'PTEZCEAMD000511'), 'local=HUB-w100');
});

test('publishedPhotos: main ones first, each once, with the file of the current one', () => {
  const link = (target: string, photoId: string) => ({ target, photoId, sizes: { thumb: { url: `https://p.example/${target}.thumb.jpg` } } });
  const shots = publishedPhotos({
    photo: link('EZC-1', 'a'),
    // The socket's main photo is also the station's; the third has none.
    points: [{ photo: link('PT1', 'a') }, { photo: link('PT2', 'b') }, { photo: null }],
    photos: [{ id: 'c', thumb: 'https://x.example/c' }, { id: 'b', thumb: 'https://x.example/b' }],
  });
  assert.deepEqual(shots, [
    { id: 'a', thumb: 'https://p.example/EZC-1.thumb.jpg?v=a', main: true },
    { id: 'b', thumb: 'https://p.example/PT2.thumb.jpg?v=b', main: true },
    { id: 'c', thumb: 'https://x.example/c', main: false },
  ]);
  assert.deepEqual(publishedPhotos({ photo: null, photos: [] }), []);
});

test('carrierFor: the station nearest to the photo, if it is in the location', () => {
  const location = { carrier: 'A', stations: new Set(['A', 'B']) };
  assert.equal(carrierFor(location, [{ id: 'X' }, { id: 'B' }, { id: 'A' }]), 'B');
  assert.equal(carrierFor(location, [{ id: 'X' }]), 'A');
  assert.equal(carrierFor(location, []), 'A');
  // The API orders by the rounded position; the exact one can say otherwise.
  const photo = { lat: 38.72049, lon: -9.1 };
  const near = [{ id: 'B', lat: 38.7177, lon: -9.1 }, { id: 'A', lat: 38.7231, lon: -9.1 }];
  assert.equal(carrierFor(location, near), 'B');
  assert.equal(carrierFor(location, byDistance(near, photo)), 'A');
});

test('locationPageHref: the location page, in the upload page’s language', () => {
  assert.equal(locationPageHref('/enviar', 'HUB-w100'), '/locais/HUB-w100');
  assert.equal(locationPageHref('/en/upload', 'EST-w7'), '/en/locations/EST-w7');
  assert.equal(locationPageHref('/enviar', null), null);
});
