// Light mode & friendly 503 fallback when Cloudflare D1 hits its daily
// free-tier limit (or is temporarily unreachable): never Cloudflare Error 1101.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import worker from '../src/index.ts';
import { SITES_KEY } from '../src/sites.ts';
import { searchSites } from '../public/mapsites.js';

const SITE = 'https://olhaoposto.ocarroeletrico.com';

// A D1 stand-in that rejects every query with a Cloudflare D1 quota error.
function brokenD1(message = 'D1_ERROR: Daily read limit exceeded') {
  const fail = () => Promise.reject(new Error(message));
  const stmt = {
    bind() { return stmt; },
    first: fail,
    all: fail,
    run: fail,
  };
  return {
    prepare() { return stmt; },
    batch: fail,
  };
}

function r2WithSites() {
  const body = JSON.stringify({
    generatedAt: '2026-12-06T04:17:00.000Z',
    sites: [
      ['EZC-AMD-00051', 38.75, -9.23, 1, 1, 'Amadora Centro'],
      ['HUB-w100', 38.72, -9.14, 4, 1, 'Centro Comercial Évora'],
    ],
  });
  return {
    async get(key: string) {
      if (key !== SITES_KEY) return null;
      return { httpEtag: '"v1"', text: async () => body };
    },
  };
}

const get = (path: string, env: object) =>
  worker.fetch(new Request(`${SITE}${path}`), env as never, {} as never);

test('home page degrades to 200 OK light mode with working interactive map when D1 quota is exceeded', async () => {
  const env = { DB: brokenD1(), PICTURES: r2WithSites() };
  for (const [path, snippet] of [
    ['/', 'Modo leve: a base de dados atingiu o limite diário'],
    ['/en/', 'Light mode: the database reached its daily free-tier limit'],
  ] as const) {
    const res = await get(path, env);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = await res.text();
    assert.ok(body.includes(snippet), path);
    assert.ok(body.includes('id="mapa"'), path);
    assert.ok(body.includes('<script type="module" src="/homemap.js"></script>'), path);
  }
  // /api/v1/sites still serves 200 OK from R2 without touching D1.
  const sites = await get('/api/v1/sites', env);
  assert.equal(sites.status, 200);
  assert.equal(((await sites.json()) as { sites: unknown[] }).sites.length, 2);
  // Static pages stay 200 OK.
  assert.equal((await get('/ajuda', env)).status, 200);
  assert.equal((await get('/privacidade', env)).status, 200);
});

test('D1-dependent HTML routes return a branded 503 page (never Error 1101) with static photo link', async () => {
  const env = { DB: brokenD1() };
  const station = await get('/postos/EZC-AMD-00051', env);
  assert.equal(station.status, 503);
  assert.equal(station.headers.get('cache-control'), 'no-store');
  assert.ok(Number(station.headers.get('retry-after')) >= 60);
  const ptBody = await station.text();
  assert.ok(ptBody.includes('Temporariamente em modo leve'));
  assert.ok(ptBody.includes('href="/"'));
  assert.ok(ptBody.includes('https://pictures.ocarroeletrico.com/EZC-AMD-00051.jpg'));

  const enLoc = await get('/en/locations/HUB-w100', env);
  assert.equal(enLoc.status, 503);
  const enBody = await enLoc.text();
  assert.ok(enBody.includes('Temporarily in light mode'));
  assert.ok(enBody.includes('href="/en/"'));
  assert.ok(enBody.includes('https://pictures.ocarroeletrico.com/HUB-w100.jpg'));

  const noPhoto = await get('/postos/sem-foto', env);
  assert.equal(noPhoto.status, 503);
  const noPhotoBody = await noPhoto.text();
  assert.ok(noPhotoBody.includes('Temporariamente em modo leve'));
  assert.equal(noPhotoBody.includes('pictures.ocarroeletrico.com/sem-foto'), false);

  // Transient non-quota D1 error gets Retry-After: 60 and generic message.
  const transient = await get('/ranking', { DB: brokenD1('D1_ERROR: internal network timeout') });
  assert.equal(transient.status, 503);
  assert.equal(transient.headers.get('retry-after'), '60');
  assert.ok((await transient.text()).includes('Base de dados indisponível'));
});

test('D1-dependent JSON API routes return 503 JSON with CORS when D1 fails (including searchStations)', async () => {
  const env = { DB: brokenD1() };
  for (const path of ['/api/v1/stations/EZC-AMD-00051', '/api/v1/stations?q=amadora', '/api/v1/ranking']) {
    const res = await get(path, env);
    assert.equal(res.status, 503, path);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(Number(res.headers.get('retry-after')) >= 60);
    const json = await res.json() as { error: string; retry_after: number };
    assert.equal(json.error, 'db_quota_exceeded', path);
    assert.ok(json.retry_after >= 60);
  }
});

test('home light mode: only a quota error promises the midnight return', async () => {
  const env = { DB: brokenD1('D1_ERROR: internal network timeout'), PICTURES: r2WithSites() };
  const res = await get('/en/', env);
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.ok(body.includes('the database is temporarily unavailable'));
  assert.ok(!body.includes('reached its daily free-tier limit'));
});

test('searchSites: an OSM reference finds the loaded site', () => {
  const sites: [string, number, number, number, 0 | 1, string | null][] = [
    ['OSM-w123', 38.7, -9.1, 1, 0, 'Posto OSM'],
    ['EZC-AMD-00051', 38.75, -9.23, 1, 1, 'Amadora Centro'],
  ];
  for (const q of ['way/123', 'w123', 'osm-w123', 'https://www.openstreetmap.org/way/123']) {
    assert.deepEqual(searchSites(sites, q).map((r) => r.id), ['OSM-w123'], q);
  }
  assert.deepEqual(searchSites(sites, 'node/123'), []);
  // The page passes Map.values(), which can be read once.
  const hub = new Map([['HUB-w100', ['HUB-w100', 38.7, -9.1, 4, 1, 'Hub']]] as never);
  assert.deepEqual(searchSites(hub.values() as never, 'w100').map((r) => r.id), ['HUB-w100']);
});

test('searchSites: client-side light-mode search matches code and name without accents', () => {
  const sites: [string, number, number, number, 0 | 1, string | null][] = [
    ['EZC-AMD-00051', 38.75, -9.23, 1, 1, 'Amadora Centro'],
    ['EDP-EVR-00001', 38.57, -7.9, 1, 0, 'Évora Praça'],
    ['HUB-w100', 38.72, -9.14, 4, 1, 'Fórum Évora'],
    ['GLP-LSB-00009', 38.71, -9.15, 1, 0, null],
  ];
  assert.deepEqual(searchSites(sites, 'evora').map((r) => r.id), ['EDP-EVR-00001', 'HUB-w100']);
  assert.deepEqual(searchSites(sites, 'forum evora').map((r) => r.id), ['HUB-w100']);
  assert.deepEqual(searchSites(sites, 'ezc-amd-00051').map((r) => r.id), ['EZC-AMD-00051']);
  assert.deepEqual(searchSites(sites, 'a'), []);
  assert.deepEqual(searchSites(sites, 'naoexiste'), []);
});
