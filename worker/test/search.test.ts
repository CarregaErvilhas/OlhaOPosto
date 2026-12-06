// Word search on the real FTS5 SQL: a country name typed next to a town must
// not narrow the town to the operators named after the country (#141).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import worker from '../src/index.ts';
import { searchStations, type Env } from '../src/data.ts';
import { d1 } from './d1.ts';

test('searchStations: "Beja, Portugal" finds every station in Beja', async () => {
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, code, name, municipality, operator, lat, lon, source, status, updated_at) VALUES
      ('IBD-BJA-00013', 'BJA-00013', 'PCUR Beja', 'Beja', 'Iberdrola Clientes Portugal, Unipessoal, Lda', 38.01, -7.86, 'nap', 'active', 'x'),
      ('EDP-BJA-00001', 'BJA-00001', 'Beja Centro', 'Beja', 'EDP Comercial', 38.02, -7.87, 'nap', 'active', 'x'),
      ('EDP-LSB-00001', 'LSB-00001', 'Lisboa', 'Lisboa', 'Galp Portugal', 38.72, -9.14, 'nap', 'active', 'x');
  `);
  const env = { DB: db } as unknown as Env;
  const ids = async (q: string) => (await searchStations(env, q, 20)).map((r) => r.id).sort();
  assert.deepEqual(await ids('beja, portugal'), ['EDP-BJA-00001', 'IBD-BJA-00013']);
  assert.deepEqual(await ids('Beja'), ['EDP-BJA-00001', 'IBD-BJA-00013']);
  // Alone, "Portugal" still searches: here, the operators named after it.
  assert.deepEqual(await ids('Portugal'), ['EDP-LSB-00001', 'IBD-BJA-00013']);
});

test('searchStations: OSM prefixes, URLs, stalls, bare ids, and road names', async () => {
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, name, address, lat, lon, source, status, osm_ref, osm_stalls, lifecycle, updated_at) VALUES
      ('OSM-w1589934811', 'Obra Covilhã', NULL, 40.28, -7.50, 'osm', 'active', 'way/1589934811', 'node/14453977047 node/14453977048', 'construction', 'x'),
      ('OSM-n14404098069', 'Obra VRSA', NULL, 37.19, -7.41, 'osm', 'active', 'node/14404098069', NULL, 'construction', 'x'),
      ('EDP-LSB-00001', 'Algarve', 'N125', 37.1, -8.0, 'nap', 'active', 'node/123456789', NULL, NULL, 'x'),
      ('EDP-PRT-00001', 'Porto', 'Rua X', 41.1, -8.6, 'nap', 'active', 'node/125999999', NULL, NULL, 'x');
  `);
  const env = { DB: db } as unknown as Env;
  const ids = async (q: string) => (await searchStations(env, q, 20)).map((r) => r.id).sort();

  for (const q of [
    'OSM-w1589934811', 'osm-w1589934811', 'OSM-W1589934811',
    'way/1589934811', 'way 1589934811', 'way:1589934811', 'way-1589934811', 'way1589934811',
    'w/1589934811', 'w:1589934811', 'w1589934811',
    'osm:way/1589934811', 'osm/way/1589934811', 'osm-way/1589934811', 'osm-1589934811', 'osm 1589934811',
    'https://www.openstreetmap.org/way/1589934811',
    'OSM-w15899', 'way/15899', 'w15899', '1589934811',
  ]) {
    assert.deepEqual(await ids(q), ['OSM-w1589934811'], q);
  }

  for (const q of [
    'node/14404098069', 'n14404098069', '14404098069',
    'https://osm.org/node/14404098069#map=19/37.18/-7.41',
  ]) {
    assert.deepEqual(await ids(q), ['OSM-n14404098069'], q);
  }

  // Charge-point stalls inside an OSM site.
  for (const q of ['node/14453977047', 'n/14453977047', 'n14453977047', 'OSM-n14453977047', '14453977047', '14453977048']) {
    assert.deepEqual(await ids(q), ['OSM-w1589934811'], q);
  }

  // NAP station linked to OSM.
  for (const q of ['node/123456789', 'n123456789', '123456789', 'osm:node/123456789']) {
    assert.deepEqual(await ids(q), ['EDP-LSB-00001'], q);
  }

  assert.deepEqual(await ids('OSM-w'), ['OSM-w1589934811']);
  assert.deepEqual(await ids('OSM-n'), ['OSM-n14404098069']);

  // Road name N125 must not match node/125999999.
  assert.deepEqual(await ids('N125'), ['EDP-LSB-00001']);

  // Type mismatch or cross-column phrase combination must not match.
  assert.deepEqual(await ids('node/1589934811'), []);
  assert.deepEqual(await ids('way/14453977047'), []);

  // Trigger keeps FTS up to date on osm_ref/osm_stalls updates.
  db.sql.exec(`UPDATE stations SET osm_stalls = 'node/999888777' WHERE id = 'OSM-w1589934811'`);
  assert.deepEqual(await ids('node/999888777'), ['OSM-w1589934811']);
  assert.deepEqual(await ids('node/14453977047'), []);

  // /pesquisa redirects directly to the OSM station page for full OSM refs and URLs.
  const ctx = { waitUntil() {} } as never;
  for (const q of ['osm-w1589934811', 'way/1589934811', 'https://www.openstreetmap.org/way/1589934811']) {
    const res = await worker.fetch(new Request(`https://olhaoposto.ocarroeletrico.com/pesquisa?q=${encodeURIComponent(q)}`), env as never, ctx);
    assert.equal(res.status, 302, q);
    assert.equal(res.headers.get('location'), '/postos/OSM-w1589934811', q);
  }

  // Migration 0035 can be re-run after dropping stations_fts and its triggers (Docs/cloudflare.md).
  db.sql.exec(`
    DROP TRIGGER stations_fts_insert;
    DROP TRIGGER stations_fts_delete;
    DROP TRIGGER stations_fts_update;
    DROP TABLE stations_fts;
  `);
  db.sql.exec(readFileSync(join(import.meta.dirname, '..', 'migrations', '0035_stations_fts_osm.sql'), 'utf8'));
  assert.deepEqual(await ids('way/1589934811'), ['OSM-w1589934811']);
});
