// The home page map's sites (src/sites.ts): the SQL on the real migrations,
// GET /api/v1/sites over the copy in R2, and the hourly cron that writes it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import worker from '../src/index.ts';
import { FACETS_KEY, FINGERPRINT_SQL, FORCED_HOUR, MANUAL_CHANGED_SQL, MISSIONS_KEY, SITES_CRON, SITES_KEY, buildSites, readHomeStats, refreshSites, type Site } from '../src/sites.ts';
import { photosExportPrefix, sitemapPrefix } from '../src/exports.ts';
import { LOCATION_ID } from '../src/locations.ts';
import { STATION_ID } from '../src/types.ts';
import { d1 } from './d1.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const NOW = new Date('2000-01-02T03:04:05Z');

// A mall hub with a station area and a loose station, an unnamed station area
// on its own, and a station in no location.
function world() {
  const db = d1();
  db.sql.exec(`
    INSERT INTO locations (id, level, name, hub_id, lat, lon, status, updated_at) VALUES
      ('HUB-w100', 'hub', 'Centro Comercial X', NULL, 38.750000123, -9.190000987, 'active', 'x'),
      ('EST-w200', 'estacao', 'Piso -1', 'HUB-w100', 38.7495, -9.1905, 'active', 'x'),
      ('EST-w300', 'estacao', NULL, NULL, 40.2, -8.4, 'active', 'x'),
      ('HUB-w400', 'hub', 'Desfeito', NULL, 39.0, -9.0, 'dissolved', 'x');
    INSERT INTO stations (id, name, lat, lon, status, location_id, area_id, updated_at) VALUES
      ('EDP-LSB-00001', 'CC X 1', 38.7495, -9.1905, 'active', 'HUB-w100', 'EST-w200', 'x'),
      ('EDP-LSB-00002', 'CC X 2', 38.7496, -9.1905, 'missing_from_nap', 'HUB-w100', 'EST-w200', 'x'),
      ('CPW-LSB-00005', 'Solta', 38.75, -9.189, 'active', 'HUB-w100', NULL, 'x'),
      ('EDP-CBR-00001', 'Coimbra B', 40.2001, -8.4, 'active', 'EST-w300', 'EST-w300', 'x'),
      ('EDP-CBR-00002', 'Coimbra A', 40.2002, -8.4, 'active', 'EST-w300', 'EST-w300', 'x'),
      ('EDP-PRT-00001', 'Porto', 41.123456789, -8.612345678, 'active', NULL, NULL, 'x'),
      ('EDP-PRT-00002', '', 41.2, -8.7, 'active', 'HUB-w400', NULL, 'x'),
      ('EDP-PRT-00009', 'Fundido', 41.3, -8.7, 'merged', NULL, NULL, 'x');
    INSERT INTO stations (id, name, lat, lon, status, source, lifecycle, location_id, updated_at) VALUES
      ('OSM-w1', 'Em obras', 37.0, -8.0, 'active', 'osm', 'construction', NULL, 'x'),
      ('OSM-w2', 'Obras antigas', 37.1, -8.0, 'active', 'osm', NULL, NULL, 'x'),
      ('OSM-w3', 'Obras no centro', 38.75, -9.19, 'active', 'osm', 'construction', 'HUB-w100', 'x'),
      ('OSM-w4', 'Hotel', 37.2, -8.0, 'active', 'osm', 'operating', NULL, 'x');
  `);
  return db;
}

let photos = 0;
// A published main photo behind `target`; `over` breaks one of the conditions.
function main(
  db: ReturnType<typeof d1>, target: string, station: string,
  over: { published?: string | null; lost?: string | null; status?: string } = {},
) {
  const id = `00000000-0000-4000-8000-${String(++photos).padStart(12, '0')}`;
  db.sql.prepare('INSERT INTO photos (id, station_id, status, created_at) VALUES (?, ?, ?, ?)')
    .run(id, station, over.status ?? 'published', 'x');
  db.sql.prepare('INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at, lost_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(target, station, id, 'x', over.published === undefined ? 'x' : over.published, over.lost ?? null);
}

async function sites(db: ReturnType<typeof d1>) {
  const body = JSON.parse((await buildSites({ DB: db } as never, NOW)).body) as { generatedAt: string; sites: Site[] };
  return new Map(body.sites.map((s) => [s[0], s]));
}
const photoOf = async (db: ReturnType<typeof d1>, id: string) => (await sites(db)).get(id)![4];

test('one site per location and per station in none; construction included and merged left out', async () => {
  const { body } = await buildSites({ DB: world() } as never, NOW);
  assert.deepEqual(JSON.parse(body), {
    generatedAt: '2000-01-02T03:04:05.000Z',
    photos: 0,
    sites: [
      // An unnamed location takes the first name of its stations.
      ['EDP-PRT-00001', 41.12346, -8.61235, 1, 0, 'Porto'],
      // Its location is dissolved: it stands on its own.
      ['EDP-PRT-00002', 41.2, -8.7, 1, 0, null],
      ['EST-w300', 40.2, -8.4, 2, 0, 'Coimbra A'],
      // The location's position and name; includes the station under construction in it.
      ['HUB-w100', 38.75, -9.19, 4, 0, 'Centro Comercial X'],
      // Under construction, only on OpenStreetMap.
      ['OSM-w1', 37, -8, 1, 0, 'Em obras'],
      ['OSM-w2', 37.1, -8, 1, 0, 'Obras antigas'],
      // In service, only on OpenStreetMap.
      ['OSM-w4', 37.2, -8, 1, 0, 'Hotel'],
    ],
  });
  // Compact: no spaces between the values.
  assert.ok(body.includes('"sites":[["EDP-PRT-00001",41.12346,'));
});

test('a station that left its source stays on the map only with a main photo, or in service on OSM', async () => {
  const db = world();
  db.sql.exec(`
    INSERT INTO stations (id, lat, lon, status, source, lifecycle, updated_at) VALUES
      ('EDP-FAR-00001', 37.01, -7.9, 'missing_from_nap', 'nap', NULL, 'x'),
      ('EDP-FAR-00002', 37.02, -7.9, 'missing_from_nap', 'nap', 'operating', 'x'),
      ('EDP-FAR-00003', 37.03, -7.9, 'missing_from_nap', 'nap', NULL, 'x'),
      ('OSM-n1', 37.04, -7.9, 'missing_from_osm', 'osm', 'construction', 'x'),
      ('OSM-n2', 37.05, -7.9, 'missing_from_osm', 'osm', 'operating', 'x'),
      ('OSM-n3', 37.06, -7.9, 'missing_from_osm', 'osm', 'operating', 'x'),
      ('CNF-0000000001', 37.07, -7.9, 'missing_from_list', 'lead', 'unconfirmed', 'x');
  `);
  const before = (await buildSites({ DB: world() } as never, NOW)).stats.totalSites;
  main(db, 'EDP-FAR-00003', 'EDP-FAR-00003');
  main(db, 'OSM-n3', 'OSM-n3');
  const { body, facetsBody, stats } = await buildSites({ DB: db } as never, NOW);
  const ids = (JSON.parse(body) as { sites: Site[] }).sites.map((s) => s[0]);
  assert.deepEqual(ids.filter((id) => /^(EDP-FAR|OSM-n|CNF)-?/.test(id)), ['EDP-FAR-00002', 'EDP-FAR-00003', 'OSM-n3']);
  assert.equal(stats.totalSites, before + 3);
  // The stations without a photo: 10 of world() that are active, and the one in service.
  assert.equal((JSON.parse(facetsBody) as { total: number }).total, 11);
});

test('a station in no location takes the name of the location on the same OSM element', async () => {
  const db = world();
  db.sql.exec(`
    INSERT INTO locations (id, level, name, hub_id, osm_element, lat, lon, status, updated_at) VALUES
      ('HUB-w500', 'hub', 'Centro Comercial Y', NULL, 'way/500', 40.5, -8.6, 'active', 'x'),
      ('EST-w500', 'estacao', 'Piso 0', 'HUB-w500', 'way/500', 40.5001, -8.6001, 'active', 'x'),
      ('EST-r502', 'estacao', 'Sem elemento', NULL, NULL, 40.52, -8.62, 'active', 'x');
    INSERT INTO stations (id, name, osm_ref, lat, lon, status, source, lifecycle, location_id, updated_at) VALUES
      ('OSM-w500', NULL, 'way/500', 40.5002, -8.6002, 'active', 'osm', 'operating', NULL, 'x'),
      ('OSM-w501', 'Proprio', 'way/500', 40.5003, -8.6003, 'active', 'osm', 'operating', NULL, 'x'),
      ('OSM-r502', NULL, 'relation/502', 40.5201, -8.6201, 'active', 'osm', 'operating', NULL, 'x'),
      ('OSM-w503', '', 'way/503', 40.51, -8.61, 'active', 'osm', 'operating', NULL, 'x');
  `);
  const all = await sites(db);
  // The station area wins over the hub on the same element; a station's own
  // name always wins; the id stands in for a missing osm_element; and there is
  // no name to borrow.
  assert.equal(all.get('OSM-w500')![5], 'Piso 0');
  assert.equal(all.get('OSM-w501')![5], 'Proprio');
  assert.equal(all.get('OSM-r502')![5], 'Sem elemento');
  assert.equal(all.get('OSM-w503')![5], null);
});

test('siteLabel: replaces vague names (empty, municipality-only, bare code) uniformly across all sources', async () => {
  const db = world();
  db.sql.exec(`
    INSERT INTO stations (id, code, name, address, municipality, operator, lat, lon, source, status, lifecycle, updated_at) VALUES
      ('DTE-AGD-00024', 'AGD-00024', 'Águeda', 'Rua Joaquim Valente de Almeida', 'Águeda', 'DTE', 40.58, -8.45, 'nap', 'active', NULL, 'x'),
      ('GLP-ALB-00015', 'ALB-00015', 'Albergaria a Velha', 'R. Cubo 66, Angeja', 'Albergaria-a-Velha', 'Galp Power OPC', 40.67, -8.55, 'nap', 'active', NULL, 'x'),
      ('HLX-ALB-00003', 'ALB-00003', NULL, 'Avenida 5 de Outubro, 77', 'Albergaria-a-Velha', 'Helexia', 40.71, -8.48, 'nap', 'active', NULL, 'x'),
      ('OSM-w1453379978', NULL, NULL, NULL, 'Aveiro', 'Evio', 40.58, -8.58, 'osm', 'active', 'operating', 'x'),
      ('OSM-n13763131247', 'AGD-00036', 'AGD-00036', NULL, 'Águeda', 'DTE', 40.61, -8.47, 'osm', 'active', 'construction', 'x'),
      ('OSM-n10939567581', NULL, NULL, NULL, 'Óbidos', NULL, 39.36, -9.15, 'osm', 'active', 'operating', 'x'),
      ('CNF-77901112c0', NULL, NULL, 'Rua Nova', 'Aveiro', NULL, 40.56, -8.56, 'lead', 'active', 'unconfirmed', 'x'),
      ('MAN-BBBBBBBBBB', NULL, 'Águeda', 'Rua do Mercado', 'Águeda', 'Operador X', 40.57, -8.44, 'manual', 'active', NULL, 'x');
  `);
  const all = await sites(db);
  assert.equal(all.get('DTE-AGD-00024')![5], 'Rua Joaquim Valente de Almeida, Águeda');
  assert.equal(all.get('GLP-ALB-00015')![5], 'R. Cubo 66, Angeja, Albergaria-a-Velha');
  assert.equal(all.get('HLX-ALB-00003')![5], 'Avenida 5 de Outubro, 77, Albergaria-a-Velha');
  assert.equal(all.get('OSM-w1453379978')![5], 'Evio, Aveiro');
  assert.equal(all.get('OSM-n13763131247')![5], 'DTE, Águeda (AGD-00036)');
  assert.equal(all.get('OSM-n10939567581')![5], 'Óbidos');
  assert.equal(all.get('CNF-77901112c0')![5], 'Rua Nova, Aveiro');
  assert.equal(all.get('MAN-BBBBBBBBBB')![5], 'Rua do Mercado, Águeda');
});

test('siteLabel: whole-word city match, OSM borrow after vague name, and location station inheritance before city fallback', async () => {
  const db = world();
  db.sql.exec(`
    INSERT INTO locations (id, level, name, address, municipality, osm_element, lat, lon, status, updated_at) VALUES
      ('EST-w600', 'estacao', 'Hotel Sol', NULL, 'Aveiro', 'way/600', 40.6, -8.6, 'active', 'x'),
      ('EST-w601', 'estacao', NULL, NULL, 'Aveiro', NULL, 40.61, -8.61, 'active', 'x');
    INSERT INTO stations (id, code, name, address, municipality, operator, osm_ref, location_id, lat, lon, source, status, updated_at) VALUES
      ('EDP-FAR-00001', 'FAR-00001', NULL, 'Rua do Farol', 'Faro', 'EDP', NULL, NULL, 37.01, -7.93, 'nap', 'active', 'x'),
      ('OSM-w600', 'AGD-00024', 'AGD-00024', 'Rua X', 'Aveiro', 'DTE', 'way/600', NULL, 40.6, -8.6, 'osm', 'active', 'x'),
      ('EDP-AVR-00099', 'AVR-00099', 'Hotel Ria', NULL, 'Aveiro', 'EDP', NULL, 'EST-w601', 40.61, -8.61, 'nap', 'active', 'x');
  `);
  const all = await sites(db);
  assert.equal(all.get('EDP-FAR-00001')![5], 'Rua do Farol, Faro');
  assert.equal(all.get('OSM-w600')![5], 'Hotel Sol');
  assert.equal(all.get('EST-w601')![5], 'Hotel Ria');
});

test('the id says the kind: a location id is never a station of this map', async () => {
  const ids = [...(await sites(world())).keys()];
  assert.deepEqual(ids.filter((id) => LOCATION_ID.test(id)), ['EST-w300', 'HUB-w100']);
  assert.ok(ids.every((id) => STATION_ID.test(id)));
});

test('a station has a photo only with a live, published main photo of its own', async () => {
  for (const over of [{ published: null }, { lost: 'x' }, { status: 'hidden' }]) {
    const db = world();
    main(db, 'EDP-PRT-00001', 'EDP-PRT-00001', over);
    assert.equal(await photoOf(db, 'EDP-PRT-00001'), 0, JSON.stringify(over));
  }
  const db = world();
  main(db, 'EDP-PRT-00001', 'EDP-PRT-00001');
  assert.equal(await photoOf(db, 'EDP-PRT-00001'), 1);
  assert.equal(await photoOf(db, 'HUB-w100'), 0);
});

test('a location has a photo through itself, one of its areas or one of its stations', async () => {
  const cases: [string, string, string][] = [
    ['its own main photo', 'HUB-w100', 'EDP-LSB-00001'],
    ['a station area of the hub', 'EST-w200', 'EDP-LSB-00001'],
    ['a station in it', 'CPW-LSB-00005', 'CPW-LSB-00005'],
  ];
  for (const [what, target, station] of cases) {
    const db = world();
    main(db, target, station);
    const all = await sites(db);
    assert.equal(all.get('HUB-w100')![4], 1, what);
    // The count does not change with the photos, and the area never shows on its own.
    assert.equal(all.get('HUB-w100')![3], 4, what);
    assert.equal(all.has('EST-w200'), false, what);
    assert.equal(all.get('EST-w300')![4], 0, what);
  }
  const db = world();
  main(db, 'EST-w300', 'EDP-CBR-00001');
  assert.equal(await photoOf(db, 'EST-w300'), 1);
  // A dissolved station area no longer speaks for its hub.
  const gone = world();
  main(gone, 'EST-w200', 'EDP-LSB-00001');
  gone.sql.exec(`UPDATE locations SET status = 'dissolved' WHERE id = 'EST-w200'`);
  assert.equal(await photoOf(gone, 'HUB-w100'), 0);
});

// An R2 stand-in with the calls the module makes.
function bucket() {
  const objects = new Map<string, { body: string; etag: string; customMetadata?: Record<string, string> }>();
  let puts = 0;
  return {
    objects,
    puts: () => puts,
    async head(key: string) {
      const o = objects.get(key);
      return o ? { httpEtag: o.etag, customMetadata: o.customMetadata } : null;
    },
    async get(key: string) {
      const o = objects.get(key);
      return o ? { httpEtag: o.etag, text: async () => o.body } : null;
    },
    async put(key: string, body: string, options?: { customMetadata?: Record<string, string> }) {
      const etag = `"v${++puts}"`;
      objects.set(key, { body, etag, customMetadata: options?.customMetadata });
      return { httpEtag: etag };
    },
  };
}

// The statements the Worker prepares, counted.
function counted(db: ReturnType<typeof d1>) {
  let queries = 0;
  return {
    queries: () => queries,
    DB: { prepare: (q: string) => { queries++; return db.prepare(q); }, batch: db.batch },
  };
}

const waiting: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => { waiting.push(p); } } as never;
const get = (env: object, headers: Record<string, string> = {}, query = '') =>
  worker.fetch(new Request(`${SITE}/api/v1/sites${query}`, { headers }), env as never, ctx);

test('GET /api/v1/sites builds the file once when R2 has none, then only reads it', async () => {
  const db = counted(world());
  const r2 = bucket();
  const env = { DB: db.DB, PICTURES: r2 };
  const first = await get(env);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(first.headers.get('cache-control'), 'public, max-age=300');
  assert.equal(first.headers.get('access-control-allow-origin'), '*');
  assert.equal(first.headers.get('etag'), '"v1"');
  const body = await first.text();
  assert.equal(body, r2.objects.get(SITES_KEY)!.body);
  // The claim, then the build.
  assert.equal(db.queries(), 4);
  const second = await get(env);
  assert.equal(await second.text(), body);
  assert.equal(db.queries(), 4);
  assert.equal(r2.puts(), 3);
  assert.ok(r2.objects.has(FACETS_KEY));
});

test('a failed facets write does not fail the request that built the map, and the cron retries it', async () => {
  const r2 = bucket();
  const put = r2.put;
  r2.put = async (key, body, options) => {
    if (key === FACETS_KEY) throw new Error('R2 put failed');
    return put(key, body, options);
  };
  const env = { DB: world(), PICTURES: r2 };
  const res = await get(env);
  assert.equal(res.status, 200);
  assert.ok(r2.objects.has(SITES_KEY));
  assert.ok(!r2.objects.has(FACETS_KEY));
  // The cron sees the missing facets, builds again and, being strict, throws while R2 rejects.
  await assert.rejects(refreshSites(env as never, quiet));
  r2.put = put;
  assert.equal(await refreshSites(env as never, quiet), true);
  assert.ok(r2.objects.has(FACETS_KEY));
});

test('before the file exists, concurrent reads build it once and the others get 503', async () => {
  const r2 = bucket();
  const env = { DB: world(), PICTURES: r2 };
  const both = await Promise.all([get(env), get(env)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 503]);
  assert.equal(r2.puts(), 3);
  const waiting503 = both.find((r) => r.status === 503)!;
  assert.equal(waiting503.headers.get('retry-after'), '60');
  assert.equal(waiting503.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await waiting503.json(), { error: 'not_ready' });
});

test('a first build whose put fails is not repeated until its claim is an hour old', async () => {
  const db = world();
  const q = counted(db);
  const r2 = bucket();
  const env = { DB: q.DB, PICTURES: { ...r2, put: async () => { throw new Error('R2 down'); } } };
  await assert.rejects(get(env), /R2 down/);
  const after = q.queries();
  assert.equal((await get(env)).status, 503);
  assert.equal(q.queries(), after + 1);
  db.sql.exec(`UPDATE import_state SET value = '2000-01-01T00:00:00.000Z' WHERE key = 'sites_first_build'`);
  assert.equal((await get({ DB: q.DB, PICTURES: r2 })).status, 200);
  assert.equal(r2.puts(), 3);
});

test('GET /api/v1/sites answers 304 to the ETag it gave, weak or not', async () => {
  const env = { DB: world(), PICTURES: bucket() };
  const etag = (await get(env)).headers.get('etag')!;
  for (const sent of [etag, `W/${etag}`, `"other", ${etag}`]) {
    const res = await get(env, { 'if-none-match': sent });
    assert.equal(res.status, 304, sent);
    assert.equal(res.headers.get('etag'), etag);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=300');
    assert.equal(await res.text(), '');
  }
  assert.equal((await get(env, { 'if-none-match': '"old"' })).status, 200);
});

test('GET /api/v1/sites: the Cache API answers without R2 or D1, whatever the query string', async (t) => {
  const store = new Map<string, Response>();
  (globalThis as { caches?: unknown }).caches = {
    default: {
      async match(req: Request) { return store.get(req.url)?.clone(); },
      async put(req: Request, res: Response) { store.set(req.url, res); },
    },
  };
  t.after(() => { delete (globalThis as { caches?: unknown }).caches; });
  const first = await get({ DB: world(), PICTURES: bucket() });
  const body = await first.text();
  await Promise.all(waiting);
  assert.equal(store.size, 1);
  // Neither binding: a hit touches neither.
  const hit = await get({}, {}, '?x=1');
  assert.equal(await hit.text(), body);
  assert.equal((await get({}, { 'if-none-match': first.headers.get('etag')! })).status, 304);
});

test('the hourly cron writes the map, facets and export snapshots to R2', async () => {
  const db = counted(world());
  const r2 = bucket();
  const staging = bucket();
  const run: Promise<unknown>[] = [];
  await worker.scheduled({ cron: SITES_CRON, scheduledTime: NOW.getTime() } as never, { DB: db.DB, PICTURES: r2, STAGING: staging } as never,
    { waitUntil: (p: Promise<unknown>) => { run.push(p); } } as never);
  await Promise.all(run);
  assert.equal(r2.puts(), 3);
  assert.equal(staging.puts(), 2);
  assert.equal((JSON.parse(r2.objects.get(SITES_KEY)!.body) as { sites: Site[] }).sites.length, 7);
  assert.equal((JSON.parse(r2.objects.get(FACETS_KEY)!.body) as { total: number }).total, 10);
  assert.ok([...staging.objects.keys()].some((k) => k.startsWith(photosExportPrefix('1', '1'))));
  assert.ok([...staging.objects.keys()].some((k) => k.startsWith(sitemapPrefix('1', '1'))));
});

const hour = (h: number) => new Date(Date.UTC(2000, 0, 2, h, 17));
const quiet = hour((FORCED_HOUR + 1) % 24);

// A world with its file already built.
async function builtWorld() {
  const db = world();
  main(db, 'EDP-PRT-00001', 'EDP-PRT-00001', { published: '2000-01-01T00:00:00.000Z' });
  const q = counted(db);
  const r2 = bucket();
  const env = { DB: q.DB, PICTURES: r2 } as never;
  assert.equal(await refreshSites(env, quiet), true);
  return { db, q, r2, env };
}

test('nothing changed: one query, no build', async () => {
  const { q, r2, env } = await builtWorld();
  const before = q.queries();
  assert.equal(await refreshSites(env, quiet), false);
  assert.equal(q.queries(), before + 1);
  assert.equal(r2.puts(), 3);
});

test('each thing the file depends on makes the next run build, once', async () => {
  const later = '2000-02-01T00:00:00.000Z';
  const changes: [string, (db: ReturnType<typeof d1>) => void][] = [
    ['the first import marker', (db) => db.sql.exec(`INSERT INTO import_state (key, value) VALUES ('generated_at', 'a')`)],
    ['stations written, locations refused', (db) => db.sql.exec(`INSERT INTO import_state (key, value) VALUES ('stations_applied', 'a')`)],
    ['a merge or re-key', (db) => db.sql.exec(`INSERT INTO station_aliases (old_id, new_id, created_at) VALUES ('EDP-PRT-00009', 'EDP-PRT-00001', 'x')`)],
    ['a new main photo', (db) => main(db, 'EDP-CBR-00001', 'EDP-CBR-00001', { published: later })],
    ['a main replaced', (db) => db.sql.prepare('UPDATE selections SET published_at = ?').run(later)],
    ['a main lost', (db) => db.sql.prepare('UPDATE selections SET lost_at = ?, published_at = NULL').run(later)],
    ['a photo hidden, its purge failed', (db) => db.sql.exec(`UPDATE photos SET status = 'hidden'`)],
  ];
  for (const [what, change] of changes) {
    const { db, r2, env } = await builtWorld();
    change(db);
    assert.equal(await refreshSites(env, quiet), true, what);
    assert.equal(await refreshSites(env, quiet), false, `${what}, again`);
    assert.equal(r2.puts(), 6, what);
  }
});

test('a facets or missions file left behind by a failed write makes the next run build', async () => {
  const { r2, env } = await builtWorld();
  for (const key of [FACETS_KEY, MISSIONS_KEY]) {
    r2.objects.get(key)!.customMetadata = { fingerprint: 'stale' };
    assert.equal(await refreshSites(env, quiet), true);
    assert.equal(await refreshSites(env, quiet), false);
  }
});

test('a new feed and a hidden photo shown again build too', async () => {
  const { db, env } = await builtWorld();
  db.sql.exec(`INSERT INTO import_state (key, value) VALUES ('generated_at', 'a'); UPDATE photos SET status = 'hidden'`);
  await refreshSites(env, quiet);
  db.sql.exec(`UPDATE import_state SET value = 'b' WHERE key = 'generated_at'`);
  assert.equal(await refreshSites(env, quiet), true);
  db.sql.exec(`UPDATE photos SET status = 'published'`);
  assert.equal(await refreshSites(env, quiet), true);
});

test('a manual station added or rejected builds the map file too', async () => {
  const { db, env } = await builtWorld();
  assert.equal(await refreshSites(env, quiet), false);
  // What the add and reject actions write: the station and the marker, in one
  // transaction. The marker is a counter, so a late commit still changes it.
  db.sql.exec(`BEGIN;
    INSERT INTO stations (id, name, lat, lon, source, status, added_by, added_at, updated_at)
      VALUES ('MAN-AAAAAAAAAA', 'Novo', 38.7, -9.1, 'manual', 'active', 'u-0', '2026-12-12T01:00:00Z', '2026-12-12T01:00:00Z');
    ${MANUAL_CHANGED_SQL};
    COMMIT;`);
  assert.equal(await refreshSites(env, quiet), true);
  db.sql.exec(`BEGIN;
    UPDATE stations SET status = 'rejected', updated_at = '2026-12-11T00:00:00Z' WHERE id = 'MAN-AAAAAAAAAA';
    ${MANUAL_CHANGED_SQL};
    COMMIT;`);
  assert.equal(await refreshSites(env, quiet), true);
});

test('the forced hour builds with nothing changed, and so does a file without a fingerprint or from an older version', async () => {
  const { r2, env } = await builtWorld();
  assert.equal(await refreshSites(env, hour(FORCED_HOUR)), true);
  assert.equal(r2.puts(), 6);
  r2.objects.get(SITES_KEY)!.customMetadata = { fingerprint: '[null,null,"2000-01-01T00:00:00.000Z",null,0]' };
  assert.equal(await refreshSites(env, quiet), true);
  delete r2.objects.get(SITES_KEY)!.customMetadata;
  assert.equal(await refreshSites(env, quiet), true);
  r2.objects.delete(SITES_KEY);
  assert.equal(await refreshSites(env, quiet), true);
  r2.objects.delete(FACETS_KEY);
  assert.equal(await refreshSites(env, quiet), true);
});

test('the file a request builds on first deploy carries its fingerprint', async () => {
  const db = world();
  const r2 = bucket();
  await get({ DB: db, PICTURES: r2 });
  assert.equal(await refreshSites({ DB: db, PICTURES: r2 } as never, quiet), false);
});

test('the check searches an index for every part, it never scans a table', () => {
  const plan = world().sql.prepare(`EXPLAIN QUERY PLAN ${FINGERPRINT_SQL}`).all() as { detail: string }[];
  const reads = plan.map((p) => p.detail).filter((d) => /^(SCAN|SEARCH) /.test(d) && d !== 'SCAN CONSTANT ROW');
  assert.equal(reads.length, 8, reads.join('\n'));
  assert.ok(reads.every((d) => d.startsWith('SEARCH ')), reads.join('\n'));
  assert.ok(reads.some((d) => d.includes('selections_published')), reads.join('\n'));
  // Four markers in import_state: feed, applied run, manual changes and published_photos.
  assert.equal(reads.filter((d) => d.includes('import_state')).length, 4, reads.join('\n'));
});

test('wrangler.json has both crons, and the key can never be a photo link', () => {
  const config = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'wrangler.json'), 'utf8'));
  assert.deepEqual(config.triggers.crons, ['0 */6 * * *', SITES_CRON]);
  assert.ok(SITES_KEY.includes('/'));
  assert.equal(STATION_ID.test(SITES_KEY.split('.')[0]), false);
});

test('readHomeStats reads photo and site coverage from R2 customMetadata via HEAD without GET or D1', async () => {
  const db = world();
  main(db, 'EDP-PRT-00001', 'EDP-PRT-00001');
  main(db, 'HUB-w100', 'EDP-LSB-00001');
  const r2 = bucket();
  await get({ DB: db, PICTURES: r2 });
  // Ensure readHomeStats only uses head(), never get().
  const headOnly = { head: (k: string) => r2.head(k), get: () => { throw new Error('unexpected R2 get'); } };
  const stats = await readHomeStats({ PICTURES: headOnly } as never);
  assert.deepEqual(stats, { photos: 2, sitesWithPhoto: 2, totalSites: 7 });
  // Pre-rollout object without stats metadata returns null cleanly.
  r2.objects.get(SITES_KEY)!.customMetadata = { fingerprint: 'old' };
  assert.equal(await readHomeStats({ PICTURES: headOnly } as never), null);
  assert.equal(await readHomeStats({ PICTURES: bucket() } as never), null);
  assert.equal(await readHomeStats({} as never), null);
});
