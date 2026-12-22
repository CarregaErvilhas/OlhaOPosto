import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkRemoved, diffRemoved, removableRows, removedSql, type RemovableRow } from '../scripts/lib/removed.ts';
import { missingRows, missingStationsWithPhotos } from '../src/aliases.ts';
import worker from '../src/index.ts';
import { d1 } from './d1.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const row = (id: string, extra: Partial<RemovableRow> = {}): RemovableRow =>
  ({ id, code: null, codes: null, osm_ref: null, lat: 41, lon: -8, removed_on_osm: null, gone: true, ...extra });
const gone = (element: string, codes: string[] = [], lat = 41) => ({ osm: { element }, codes, lat, lon: -8 });

test('removed: by element when the codes agree, or by a code nearby, and only on stations that are gone', () => {
  const d = diffRemoved([gone('node/1', ['A1']), gone('node/2'), gone('node/3', ['A3']), gone('node/4', ['A4'], 42)], [
    row('ELEMENT', { osm_ref: 'node/1', code: 'A1' }),
    row('NO-CODES', { osm_ref: 'node/2', code: 'ZZ' }),
    row('OTHER-CODE', { osm_ref: 'node/1', code: 'A9' }),
    row('BY-CODE', { osm_ref: 'way/9', codes: 'A8 A3' }),
    row('SAME-CODE-FAR', { code: 'A4' }),
    row('ACTIVE', { osm_ref: 'node/1', code: 'A1', gone: false }),
  ]);
  assert.deepEqual(d, { set: ['ELEMENT', 'NO-CODES', 'BY-CODE'], clear: [], dropped: 0 });
});

test('removed: the mark goes when the station is back or OSM takes it off; a feed without the array keeps it', () => {
  const back = row('BACK', { osm_ref: 'node/1', removed_on_osm: 1, gone: false });
  const off = row('OFF', { osm_ref: 'node/2', removed_on_osm: 1 });
  const kept = row('KEPT', { osm_ref: 'node/1', removed_on_osm: 1 });
  assert.deepEqual(diffRemoved([gone('node/1')], [back, off, kept]), { set: [], clear: ['BACK', 'OFF'], dropped: 1 });
  assert.deepEqual(diffRemoved(undefined, [back, off, kept]), { set: [], clear: ['BACK'], dropped: 0 });
});

test('removed: a station from OSM is its element; MOBI- makes another code', () => {
  const d = diffRemoved([gone('node/1', ['MOBI-ALM-00018'])], [
    row('OSM-n1', { osm_ref: 'node/1', codes: 'ALM-00018' }),
    row('GLP-ALM-00018', { code: 'ALM-00018' }),
    row('PWD-ALM-00018', { code: 'MOBI-ALM-00018' }),
  ]);
  assert.deepEqual(d.set, ['OSM-n1', 'PWD-ALM-00018']);
});

test('removed: which stations a run leaves gone', () => {
  const s = (id: string, status: string, source = 'nap') => ({ ...row(id), status, source });
  const rows = removableRows([
    s('LEAVES', 'active'), s('GONE', 'missing_from_nap'), s('BACK', 'missing_from_nap'), s('IN-SERVICE', 'missing_from_nap'),
    s('OSM-n1', 'missing_from_osm', 'osm'), s('STAYS', 'active'), s('OSM-n2', 'merged', 'osm'), s('CNF-1', 'missing_from_list', 'lead'),
  ], { active: new Set(['BACK', 'STAYS']), left: new Set(['LEAVES']), inService: new Set(['IN-SERVICE']) });
  assert.deepEqual(rows.filter((r) => r.gone).map((r) => r.id), ['LEAVES', 'GONE', 'OSM-n1']);
  assert.ok(!rows.some((r) => r.id === 'CNF-1'));
});

test('removed: the guard refuses to lose over half of ten or more marks', () => {
  const rows = Array.from({ length: 10 }, (_, i) => row(`S${i}`, { osm_ref: `node/${i}`, removed_on_osm: 1 }));
  assert.match(checkRemoved(diffRemoved([], rows), rows) ?? '', /10 of 10/);
  assert.equal(checkRemoved(diffRemoved(rows.slice(0, 5).map((r) => gone(r.osm_ref!)), rows), rows), null);
  assert.equal(checkRemoved(diffRemoved([], rows.slice(1)), rows.slice(1)), null);
});

test('a removed station: the page, the API and the line in the inbox', async () => {
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, code, operator, name, lat, lon, status, updated_at) VALUES
      ('CNT-3', '3', 'Continente', 'Matosinhos', 41.182258, -8.65886, 'missing_from_nap', 'x'),
      ('CNT-14', '14', 'Continente', NULL, 41.182259, -8.65886, 'active', 'x'),
      ('CNT-9', '9', 'Continente', NULL, 41.182290, -8.65886, 'active', 'x'),
      ('EDP-1', '1', 'EDP', NULL, 41.182258, -8.65886, 'active', 'x');
    INSERT INTO users (id, osm_uid, osm_name, created_at, last_login_at) VALUES ('u', 1, 'ana', 'x', 'x');
    INSERT INTO photos (id, station_id, uploader_id, panoramax_id, status, created_at) VALUES ('p1', 'CNT-3', 'u', 'pano-1', 'published', 'x');`);
  const env = { DB: db } as never;
  const get = async (path: string) => (await worker.fetch(new Request(SITE + path), env, { waitUntil() {} } as never)).text();
  // Only gone from the NAP: nothing is said about it being removed.
  assert.deepEqual((await missingStationsWithPhotos(env)).map((r) => [r.removed, r.inPlace]), [[false, null]]);
  assert.ok(!(await get('/api/v1/stations/CNT-3')).includes('removedOnOsm'));

  for (const s of removedSql({ set: ['CNT-3'], clear: [], dropped: 0 }, 't1')) db.sql.exec(s);
  const rows = await missingStationsWithPhotos(env);
  assert.deepEqual(rows.map((r) => [r.id, r.suggest, r.removed, r.inPlace?.id]), [['CNT-3', null, true, 'CNT-14']]);
  const body = missingRows('pt', rows, () => '')[0].body;
  assert.ok(body.includes('Removido, segundo o OSM') && body.includes('href="/postos/CNT-14"') && body.includes('a menos de 1 m'));
  // Shown, never filled in: it is probably another machine.
  assert.ok(!body.includes('value="CNT-14"'));
  assert.equal(JSON.parse(await get('/api/v1/stations/CNT-3')).removedOnOsm, true);
  assert.match(await get('/postos/CNT-3'), /<span class="chip warn">Removido<\/span>/);
  assert.ok((await get('/en/stations/CNT-3')).includes('was taken away'));
  // Back in the NAP: the mark says nothing, even before the import clears it.
  db.sql.exec(`UPDATE stations SET status = 'active' WHERE id = 'CNT-3'`);
  assert.ok(!(await get('/api/v1/stations/CNT-3')).includes('removedOnOsm'));
});

test('a station from OSM that was removed: no merge suggested, and never in service', async () => {
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, operator, name, lat, lon, source, status, osm_ref, lifecycle, access, removed_on_osm, updated_at) VALUES
      ('OSM-n1', 'Continente', 'Peniche', 39.36, -9.38, 'osm', 'missing_from_osm', 'node/1', 'operating', 'yes', 1, 'x');
    INSERT INTO stations (id, code, operator, lat, lon, status, updated_at) VALUES ('CNT-7', '7', 'Continente', 39.36004, -9.38, 'active', 'x');
    INSERT INTO users (id, osm_uid, osm_name, created_at, last_login_at) VALUES ('u', 1, 'ana', 'x', 'x');
    INSERT INTO photos (id, station_id, uploader_id, panoramax_id, status, created_at) VALUES ('p1', 'OSM-n1', 'u', 'pano-1', 'published', 'x');`);
  const env = { DB: db } as never;
  const rows = await missingStationsWithPhotos(env);
  assert.deepEqual(rows.map((r) => [r.id, r.suggest, r.inPlace?.id]), [['OSM-n1', null, 'CNT-7']]);
  const body = missingRows('pt', rows, () => '')[0].body;
  assert.ok(body.includes('Carrega em «Fica como está»') && !body.includes('value="CNT-7"'));
  const get = async (path: string) => (await worker.fetch(new Request(SITE + path), env, { waitUntil() {} } as never)).json() as Promise<Record<string, unknown>>;
  const [found] = (await get('/api/v1/stations?q=Peniche')).results as Record<string, unknown>[];
  for (const s of [await get('/api/v1/stations/OSM-n1'), found]) assert.deepEqual([s.lifecycle, s.removedOnOsm], [undefined, true]);
  // Not marked: the usual suggestion is back.
  db.sql.exec(`UPDATE stations SET removed_on_osm = NULL WHERE id = 'OSM-n1'`);
  assert.deepEqual((await missingStationsWithPhotos(env)).map((r) => r.suggest), ['CNT-7']);
});
