// Locations in the search (#184): /pesquisa lists the hubs and station areas
// that match, apart from the stations and linked to their pages, and the home
// page map finds them among the sites it already has.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import worker from '../src/index.ts';
import { searchLocations } from '../src/locations.ts';
import { mapConfig } from '../src/homemap.ts';
import { locationQuery } from '../src/types.ts';
import { findLocations, foundAllText, locationIdOf } from '../public/mapsites.js';
import { d1 } from './d1.ts';

function seeded() {
  const db = d1();
  db.sql.exec(`
    INSERT INTO locations (id, level, name, osm_element, hub_id, address, municipality, lat, lon, status, updated_at) VALUES
      ('HUB-w100', 'hub', 'Centro Comercial Colombo', 'way/100', NULL, NULL, NULL, 38.75, -9.19, 'active', 'x'),
      ('EST-w101', 'estacao', 'Colombo Piso -1', 'way/101', 'HUB-w100', NULL, NULL, 38.75, -9.19, 'active', 'x'),
      ('HUB-r200', 'hub', NULL, 'relation/200', NULL, 'Rua da Feira', 'Beja', 38.01, -7.86, 'active', 'x'),
      ('HUB-w300', 'hub', 'Colombo Antigo', 'way/300', NULL, NULL, NULL, 38.70, -9.10, 'dissolved', 'x'),
      ('EST-w400', 'estacao', 'Área de Serviço de Aveiras', 'way/400', NULL, NULL, NULL, 39.1, -8.9, 'active', 'x');
    INSERT INTO stations (id, code, name, municipality, operator, lat, lon, source, status, location_id, area_id, updated_at) VALUES
      ('EDP-LSB-00001', 'LSB-00001', 'Colombo P1', 'Lisboa', 'EDP Comercial', 38.75, -9.19, 'nap', 'active', 'HUB-w100', 'EST-w101', 'x'),
      ('EDP-BJA-00001', 'BJA-00001', 'Feira', 'Beja', 'EDP Comercial', 38.01, -7.86, 'nap', 'active', 'HUB-r200', NULL, 'x');
  `);
  return { db, env: { DB: db } as never };
}

test('searchLocations: names, towns, codes and OSM elements; never a dissolved location', async () => {
  const { env } = seeded();
  const ids = async (q: string) => (await searchLocations(env, q, 10)).map((r) => r.id).sort();
  // The area of a hub that is listed too is left out.
  assert.deepEqual(await ids('colombo'), ['HUB-w100']);
  assert.deepEqual(await ids('piso'), ['EST-w101']);
  assert.deepEqual(await ids('Centro Colombo'), ['HUB-w100']);
  assert.deepEqual(await ids('beja, portugal'), ['HUB-r200']);
  assert.deepEqual(await ids('feira'), ['HUB-r200']);
  assert.deepEqual(await ids('area servico aveiras'), ['EST-w400']);
  assert.deepEqual(await ids('HUB-w100'), ['HUB-w100']);
  for (const q of ['way/100', 'w100', 'https://www.openstreetmap.org/way/100', 'osm-w100']) assert.deepEqual(await ids(q), ['HUB-w100'], q);
  assert.deepEqual(await ids('relation/200'), ['HUB-r200']);
  // r200 alone is also a word: the location of that id, and a name with it.
  assert.deepEqual(await ids('r200'), ['HUB-r200']);
  assert.deepEqual(await ids('w1'), []);
  assert.deepEqual(await ids('way/300'), []);
  assert.deepEqual(await ids('node/100'), []);
  assert.deepEqual(await ids('a'), []);
  const [area] = await searchLocations(env, 'piso', 10);
  assert.equal(area.hub_id, 'HUB-w100');
  assert.equal(area.hub_name, 'Centro Comercial Colombo');
});

test('locationQuery: every station search shape is valid SQL on locations_fts', () => {
  const { db } = seeded();
  // The station search's OSM column filters name stations_fts columns: they
  // must never reach locations_fts, where they would be an error.
  for (const q of [
    'OSM-w1589934811', 'way/1589934811', 'way 1589934811', 'w:1589934811', 'w1589934811', 'osm:way/1589934811',
    'osm-1589934811', '1589934811', 'https://osm.org/node/1#map', 'node/14404098069', 'n14404098069', 'N125',
    'OSM-w', 'OSM-n', 'osm way', 'beja, portugal', 'a "b" * NEAR( name:x OR y', 'EZC-AMD-00051', 'Açores',
  ]) {
    const got = locationQuery(q);
    if (got && 'match' in got) {
      assert.doesNotThrow(() => db.sql.prepare('SELECT rowid FROM locations_fts WHERE locations_fts MATCH ?').all(got.match), q);
    }
  }
});

test('/pesquisa: locations first, marked and linked to their page, in pt and en', async () => {
  const { env } = seeded();
  const ctx = { waitUntil() {} } as never;
  const get = (path: string) => worker.fetch(new Request(`https://olhaoposto.ocarroeletrico.com${path}`), env, ctx);
  const pt = await (await get('/pesquisa?q=colombo')).text();
  assert.ok(pt.includes('<h2 id="loc-h">Locais</h2>') && pt.includes('1 local para «colombo»'));
  assert.ok(pt.includes('<a href="/locais/HUB-w100">Centro Comercial Colombo</a>'));
  assert.ok(pt.includes('Local · hub') && !pt.includes('/locais/EST-w101'));
  const area = await (await get('/pesquisa?q=piso')).text();
  assert.ok(area.includes('Local · estação de carregamento') && area.includes('Faz parte de <a href="/locais/HUB-w100">'));
  assert.ok(pt.includes('<h2 id="st-h">Postos</h2>') && pt.includes('href="/postos/EDP-LSB-00001"'));
  assert.ok(pt.indexOf('loc-h') < pt.indexOf('st-h'));
  assert.ok(!pt.includes('HUB-w300'));
  const en = await (await get('/en/search?q=beja')).text();
  assert.ok(en.includes('<h2 id="loc-h">Locations</h2>') && en.includes('Location · hub'));
  // An unnamed hub shows its address and town.
  assert.ok(en.includes('<a href="/en/locations/HUB-r200"><span lang="pt-PT">Rua da Feira, Beja</span></a>'), en.slice(en.indexOf('loc-h'), en.indexOf('st-h')));
  // Only a location: no stations, said so.
  const only = await (await get('/pesquisa?q=aveiras')).text();
  assert.ok(only.includes('/locais/EST-w400') && only.includes('Nenhum posto encontrado para «aveiras».'));
  // No location: the page is as before, without the sections.
  const none = await (await get('/pesquisa?q=EDP')).text();
  assert.ok(!none.includes('loc-h') && none.includes('href="/postos/EDP-BJA-00001"'));
  // A location code goes to its page, in any case.
  for (const [q, to] of [['hub-W100', '/locais/HUB-w100'], ['EST-w101', '/locais/EST-w101']]) {
    const res = await get(`/pesquisa?q=${q}`);
    assert.equal(res.status, 302, q);
    assert.equal(res.headers.get('location'), to);
  }
  assert.equal((await get('/en/search?q=HUB-r200')).headers.get('location'), '/en/locations/HUB-r200');
});

test('searchLocations: the areas left out do not cut the list short', async () => {
  const { db, env } = seeded();
  // Hub HUB-w100 and its area match "colombo"; add more hubs that match too.
  for (let i = 0; i < 4; i++) db.sql.exec(`INSERT INTO locations (id, level, name, lat, lon, updated_at) VALUES ('HUB-w9${i}', 'hub', 'Colombo ${i}', 38, -9, 'x')`);
  db.sql.exec(`INSERT INTO locations (id, level, name, hub_id, lat, lon, updated_at) VALUES ('EST-w99', 'estacao', 'Colombo Zona', 'HUB-w100', 38, -9, 'x')`);
  const got = await searchLocations(env, 'colombo', 5);
  assert.equal(got.length, 5);
  // No area comes after its own hub.
  got.forEach((r, i) => assert.ok(!r.hub_id || !got.slice(0, i).some((h) => h.id === r.hub_id), r.id));
});

test('searchLocations: an area is only left out under a hub that is listed', async () => {
  const { db, env } = seeded();
  // The area ranks above ten other hubs and its own: with a limit of 2 the
  // hub is cut, so the area must stay.
  db.sql.exec(`UPDATE locations SET name = 'Zona Norte Norte Norte' WHERE id = 'EST-w101'`);
  db.sql.exec(`UPDATE locations SET name = 'Hub Norte' WHERE id = 'HUB-w100'`);
  for (let i = 0; i < 3; i++) db.sql.exec(`INSERT INTO locations (id, level, name, lat, lon, updated_at) VALUES ('HUB-w8${i}', 'hub', 'Norte Norte ${i}', 38, -9, 'x')`);
  const got = (await searchLocations(env, 'norte', 2)).map((r) => r.id);
  assert.equal(got[0], 'EST-w101');
  assert.equal(got.length, 2);
});

test('locations_fts: the triggers follow the import, and 0037 can be re-run', async () => {
  const { db, env } = seeded();
  const ids = async (q: string) => (await searchLocations(env, q, 10)).map((r) => r.id).sort();
  db.sql.exec(`UPDATE locations SET name = 'Vasco da Gama' WHERE id = 'HUB-w100'`);
  assert.deepEqual(await ids('vasco'), ['HUB-w100']);
  assert.deepEqual(await ids('centro comercial'), []);
  db.sql.exec(`UPDATE locations SET status = 'dissolved' WHERE id = 'EST-w400'`);
  assert.deepEqual(await ids('aveiras'), []);
  db.sql.exec(`INSERT INTO locations (id, level, name, lat, lon, updated_at) VALUES ('HUB-w500', 'hub', 'Arena Évora', 38.5, -7.9, 'x')`);
  assert.deepEqual(await ids('evora'), ['HUB-w500']);
  // As with stations_fts (Docs/cloudflare.md): drop, export, re-run the migration.
  db.sql.exec(`DROP TRIGGER locations_fts_insert; DROP TRIGGER locations_fts_delete; DROP TRIGGER locations_fts_update; DROP TABLE locations_fts;`);
  db.sql.exec(readFileSync(join(import.meta.dirname, '..', 'migrations', '0037_locations_fts.sql'), 'utf8'));
  assert.deepEqual(await ids('vasco'), ['HUB-w100']);
  assert.deepEqual(await ids('arena'), ['HUB-w500']);
});

test('findLocations: the home map finds locations among its sites, by word prefix', () => {
  const sites: [string, number, number, number, 0 | 1, string | null][] = [
    ['HUB-w100', 38.75, -9.19, 12, 1, 'Centro Comercial Colombo'],
    ['EST-w400', 39.1, -8.9, 4, 0, 'Área de Serviço de Aveiras'],
    ['HUB-r200', 38.01, -7.86, 2, 0, 'Feira Nova'],
    ['EDP-LSB-00001', 38.75, -9.19, 1, 0, 'Colombo P1'],
  ];
  const ids = (q: string) => findLocations(new Map(sites.map((s) => [s[0], s])).values() as never, q).map((r) => r.id);
  assert.deepEqual(ids('colombo'), ['HUB-w100']);
  assert.deepEqual(ids('area servico'), ['EST-w400']);
  assert.deepEqual(ids('ombo'), []);
  assert.deepEqual(ids('ca'), []);
  assert.deepEqual(ids('feira portugal'), ['HUB-r200']);
  assert.deepEqual(ids('hub-W100'), ['HUB-w100']);
  assert.deepEqual(ids('way/400'), ['EST-w400']);
  assert.deepEqual(ids('relation/200'), ['HUB-r200']);
  assert.deepEqual(ids('r200'), ['HUB-r200']);
  assert.deepEqual(ids('w1'), []);
  assert.deepEqual(ids('a'), []);
  assert.deepEqual(findLocations(sites, 'colombo')[0], { id: 'HUB-w100', name: 'Centro Comercial Colombo', lat: 38.75, lon: -9.19, stations: 12, location: true });
  assert.equal(locationIdOf(' est-W101 '), 'EST-w101');
  assert.equal(locationIdOf('EDP-LSB-00001'), null);
});

test('foundAllText: locations and stations in one heading, pt and en', () => {
  const pt = mapConfig('pt').t;
  const en = mapConfig('en').t;
  assert.equal(foundAllText(pt, 3, 0), '3 postos encontrados');
  assert.equal(foundAllText(pt, 0, 1), '1 local encontrado');
  assert.equal(foundAllText(pt, 5, 2), '2 locais; 5 postos encontrados');
  assert.equal(foundAllText(en, 1, 1), '1 location; 1 station found');
  assert.equal(foundAllText(pt, 20, 10), '10 locais; primeiros 20 postos encontrados');
});

test('GET /api/v1/locations: by words, and by the stations near a point', async () => {
  const { db, env } = seeded();
  db.sql.exec(`
    INSERT INTO stations (id, name, municipality, lat, lon, source, status, access, location_id, updated_at) VALUES
      ('EDP-LSB-00002', 'Colombo P2', 'Lisboa', 38.752, -9.19, 'nap', 'active', NULL, 'HUB-w100', 'x'),
      ('EDP-LSB-00003', 'Colombo Antigo', 'Lisboa', 38.75, -9.19, 'nap', 'active', NULL, 'HUB-w300', 'x'),
      ('EDP-LSB-00004', 'Solto', 'Lisboa', 38.75, -9.19, 'nap', 'active', NULL, NULL, 'x'),
      ('EDP-AVR-00001', 'Aveiras', 'Azambuja', 38.7501, -9.19, 'nap', 'active', 'customers', 'EST-w400', 'x');
  `);
  const ctx = { waitUntil() {} } as never;
  const get = (query: string) => worker.fetch(new Request(`https://olhaoposto.ocarroeletrico.com/api/v1/locations?${query}`), env, ctx);
  type Row = { id: string; level: string; municipality: string | null; hub: unknown; page: string; nearest?: { id: string }; distance_m?: number };
  const results = async (query: string) => (await (await get(query)).json() as { results: Row[] }).results;

  const [colombo, ...more] = await results('q=colombo');
  assert.deepEqual(more, []);
  assert.equal(colombo.id, 'HUB-w100');
  assert.equal(colombo.level, 'hub');
  assert.equal(new URL(colombo.page).pathname, '/locais/HUB-w100');
  assert.ok(!('nearest' in colombo) && !('distance_m' in colombo));
  assert.deepEqual((await results('q=piso'))[0].hub, { id: 'HUB-w100', name: 'Centro Comercial Colombo' });

  // The hub once, at its nearest station, with that station's town; not its area,
  // a dissolved location, a station in none or one only for customers.
  const near = await results('lat=38.752&lon=-9.19&radius=500');
  assert.deepEqual(near.map((r) => [r.id, r.nearest?.id, r.distance_m, r.municipality]), [['HUB-w100', 'EDP-LSB-00002', 0, 'Lisboa']]);
  assert.equal((await results('lat=38.75&lon=-9.19'))[0].nearest?.id, 'EDP-LSB-00001');
  assert.deepEqual(await results('lat=38.76&lon=-9.19&radius=500'), []);

  for (const [query, error] of [['', 'q_required'], ['q=a', 'q_required'], ['lat=38.7', 'bad_coordinates'], ['q=colombo&lat=38.7&lon=-9.1', 'q_or_coordinates']]) {
    const res = await get(query);
    assert.equal(res.status, 400, query);
    assert.equal((await res.json() as { error: string }).error, error, query);
  }
});
