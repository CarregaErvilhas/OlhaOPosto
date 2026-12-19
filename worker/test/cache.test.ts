import assert from 'node:assert/strict';
import { test } from 'node:test';

import worker from '../src/index.ts';
import { d1 } from './d1.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';

function world() {
  const db = d1();
  db.sql.exec(`
    INSERT INTO locations (id, kind, name, osm_element, lat, lon, level, status, updated_at) VALUES
      ('EST-w1', 'station_area', 'Estação Teste', 'way/1', 38.75, -9.19, '', 'active', '2000-01-01');
    INSERT INTO stations (id, code, operator, name, municipality, lat, lon, status, location_id, area_id, updated_at) VALUES
      ('EDP-LSB-00001', 'LSB-00001', 'EDP', 'Posto Teste', 'Lisboa', 38.75, -9.19, 'active', 'EST-w1', 'EST-w1', '2000-01-01');
    INSERT INTO photos (id, station_id, credit, status, kind, panoramax_id, approved_at, created_at) VALUES
      ('p1', 'EDP-LSB-00001', 'Ana', 'published', 'photo', 'pic-1', '2000-01-02', '2000-01-01');
  `);
  const env = { DB: db, SEARCH_LIMIT: { limit: async () => ({ success: true }) } };
  const get = (path: string) => worker.fetch(new Request(SITE + path), env as never, { waitUntil() {} } as never);
  return { get };
}

test('public HTML pages and live place JSON send Cache-Control: public, no-cache', async () => {
  const { get } = world();
  const paths = [
    '/',
    '/en/',
    '/postos/EDP-LSB-00001',
    '/en/stations/EDP-LSB-00001',
    '/locais/EST-w1',
    '/en/locations/EST-w1',
    '/p/p1',
    '/en/p/p1',
    '/postos/sem-foto',
    '/en/stations/without-photo',
    '/ranking',
    '/en/ranking',
    '/volta',
    '/en/trip',
    '/ajuda',
    '/en/help',
    '/api/v1/stations/EDP-LSB-00001',
    '/api/v1/stations/EDP-LSB-00001/feedback',
    '/api/v1/locations/EST-w1',
  ];
  for (const path of paths) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('cache-control'), 'public, no-cache', path);
  }
});

test('static and bulk API endpoints keep their max-age cache headers', async () => {
  const { get } = world();
  const openapi = await get('/api/v1/openapi.json');
  assert.equal(openapi.status, 200);
  assert.equal(openapi.headers.get('cache-control'), 'public, max-age=3600');

  const mainPhotos = await get('/api/v1/main-photos');
  assert.equal(mainPhotos.status, 200);
  assert.equal(mainPhotos.headers.get('cache-control'), 'public, max-age=300');
});
