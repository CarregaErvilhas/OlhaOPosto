// Who a station is for (Docs/arquitetura.md, *Acesso*): a private one is nowhere,
// one only for the customers of the place is in no list, but keeps its page.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkConstructionMissing, constructionSql, diffConstruction, toConstructionRows, type CurrentRow, type FeedPlanned } from '../scripts/lib/construction.ts';
import { checkMissing, diff, privateIds, toRows, toSql, type CurrentStation, type Feed } from '../scripts/lib/stations.ts';
import worker from '../src/index.ts';
import { buildSites, type Site } from '../src/sites.ts';
import { d1 } from './d1.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const site = (id: string, access?: string) => ({
  id, code: id.slice(4), lat: 38.7, lon: -9.2, name: `Posto ${id}`, osm: { element: null, access }, points: [{ id: '1', evse: `PT*EDP*E*${id}` }],
});
const feed = (sites: Feed['sites'], more: Partial<Feed> = {}): Feed => ({ schema: 2, generatedAt: '2026-01-01T00:00:00Z', sites, ...more });

type Db = ReturnType<typeof d1>;
// One import of the NAP stations, as scripts/import-stations.ts runs it.
function importNap(db: Db, f: Feed) {
  const current = {
    stations: db.sql.prepare('SELECT * FROM stations').all() as unknown as CurrentStation[],
    evses: db.sql.prepare('SELECT * FROM evses').all() as never[],
  };
  const d = diff(toRows(f), current, privateIds(f));
  for (const s of toSql(d, f.generatedAt)) db.sql.exec(s);
  return { d, current };
}
const row = (db: Db, id: string) => ({ ...db.sql.prepare('SELECT status, access FROM stations WHERE id = ?').get(id) }) as { status: string; access: string | null };

test('a station that turns private has no page, and comes back when it opens', async () => {
  const db = d1();
  const get = async (path: string) => (await worker.fetch(new Request(SITE + path), { DB: db } as never, { waitUntil() {} } as never)).status;
  importNap(db, feed([site('EDP-A', 'yes'), site('EDP-B', 'yes')]));
  db.sql.exec(`INSERT INTO photos (id, station_id, panoramax_set, panoramax_id, status, approved_at, created_at) VALUES
    ('00000000-0000-0000-0000-00000000000a', 'EDP-A', 's', 'p', 'published', 'x', 'x')`);
  const all = ['/api/v1/stations/EDP-A', '/postos/EDP-A', '/api/v1/evses/PTEDPEEDP-A', '/tomadas/PTEDPEEDP-A', '/p/00000000-0000-0000-0000-00000000000a'];
  for (const p of all) assert.notEqual(await get(p), 404, p);
  // Both feeds: the one that still lists it as private, and the one with only its id.
  for (const f of [feed([site('EDP-A', 'private'), site('EDP-B', 'yes')]), feed([site('EDP-B', 'yes')], { private: ['EDP-A', 'OSM-n1'] })]) {
    const { d } = importNap(db, f);
    assert.deepEqual([d.missingStations, d.missingEvses.length], [[], 0]);   // it did not leave the NAP
    assert.equal(row(db, 'EDP-A').status, 'private');
    for (const p of all) assert.equal(await get(p), 404, p);
  }
  assert.equal(importNap(db, feed([site('EDP-B', 'yes')], { private: ['EDP-A'] })).d.hideStations.length, 0);   // nothing to write again
  importNap(db, feed([site('EDP-A', 'yes'), site('EDP-B', 'yes')]));
  assert.equal(row(db, 'EDP-A').status, 'active');
  assert.equal(await get('/api/v1/stations/EDP-A'), 200);
});

test('a new private station never enters, and a feed that hides the network is refused', () => {
  const db = d1();
  importNap(db, feed([site('EDP-A', 'private'), site('EDP-B', 'yes')]));
  assert.deepEqual(db.sql.prepare('SELECT id FROM stations').all().map((r) => r.id), ['EDP-B']);
  const { d, current } = importNap(d1(), feed([]));
  assert.equal(checkMissing(d, current.stations), null);
  const all = importNap(db, feed([], { private: ['EDP-B'] }));
  assert.match(checkMissing(all.d, all.current.stations) ?? '', /1 private/);
});

test('only for customers: the NAP station says so; yes is not stored', () => {
  const { stations } = toRows(feed([site('EDP-A', 'customers'), site('EDP-B', 'yes'), site('EDP-C')]));
  assert.deepEqual(stations.map((s) => s.access), ['customers', null, null]);
});

test('private stations from OSM: not missing, not merged, back when listed', () => {
  const planned = (id: string, over: Partial<FeedPlanned> = {}): FeedPlanned => ({ id, lifecycle: 'operating', access: 'yes', lat: 38.7, lon: -9.2, ...over });
  const rows = toConstructionRows([planned('OSM-n1'), planned('OSM-n2')], new Set(['OSM-n1']));
  assert.deepEqual(rows.map((r) => r.id), ['OSM-n2']);
  assert.equal(toConstructionRows([planned('OSM-n3', { lifecycle: 'construction', access: 'customers' })])[0].access, 'customers');
  const cur = (id: string, status: string): CurrentRow => ({ ...toConstructionRows([planned(id)])[0], status });
  const nap = [{ id: 'EDP-A', status: 'active', code: null, osm_ref: 'node/1' }];
  const d = diffConstruction(rows, [cur('OSM-n1', 'private'), cur('OSM-n2', 'active')], nap);
  assert.deepEqual([d.missing, d.merges, d.upsert], [[], [], []]);
  assert.equal(checkConstructionMissing(d, [cur('OSM-n1', 'private')]), null);
  const back = diffConstruction(toConstructionRows([planned('OSM-n1')]), [cur('OSM-n1', 'private')], []);
  assert.match(constructionSql(back, 'x').join('\n'), /SET status = 'active'.*WHERE id = 'OSM-n1'/);
});

test('a station only for customers is in no list, map or search, and keeps its page', async () => {
  const db = d1();
  db.sql.exec(`
    INSERT INTO locations (id, level, name, lat, lon, status, updated_at) VALUES
      ('EST-w1', 'estacao', 'Hotel Fechado', 38.7, -9.2, 'active', 'x'), ('EST-w2', 'estacao', 'Hotel Aberto', 38.7, -9.2, 'active', 'x');
    INSERT INTO stations (id, opc, operator, name, municipality, lat, lon, source, status, lifecycle, access, location_id, area_id, updated_at) VALUES
      ('EDP-C1', 'EDP', 'EDP', 'Hotel um', 'Lisboa', 38.7, -9.2, 'nap', 'active', NULL, 'customers', 'EST-w1', 'EST-w1', 'x'),
      ('EDP-C2', 'EDP', 'EDP', 'Hotel dois', 'Lisboa', 38.7, -9.2, 'nap', 'active', NULL, 'customers', 'EST-w2', 'EST-w2', 'x'),
      ('EDP-O1', 'EDP', 'EDP', 'Hotel tres', 'Lisboa', 38.7, -9.2, 'nap', 'active', NULL, NULL, 'EST-w2', 'EST-w2', 'x'),
      ('OSM-n1', NULL, 'Tesla', 'Hotel quatro', 'Lisboa', 38.7, -9.2, 'osm', 'active', 'operating', 'customers', NULL, NULL, 'x'),
      ('OSM-n2', NULL, 'Tesla', 'Hotel cinco', 'Lisboa', 38.7, -9.2, 'osm', 'active', 'operating', 'yes', NULL, NULL, 'x');`);
  const env = { DB: db } as never;
  const get = (path: string) => worker.fetch(new Request(SITE + path), env, { waitUntil() {} } as never);
  const open = ['EDP-O1', 'OSM-n2'];
  for (const q of ['q=hotel', 'has_photo=false', 'municipality=lisboa', 'lat=38.7&lon=-9.2&radius=500']) {
    const got = (await (await get(`/api/v1/stations?${q}`)).json()) as { results: { id: string }[] };
    assert.deepEqual(got.results.map((r) => r.id).sort(), open, q);
  }
  const { body, stats } = await buildSites(env);
  const sites = (JSON.parse(body) as { sites: Site[] }).sites;
  assert.deepEqual(sites.map((s) => [s[0], s[3]]), [['EST-w2', 1], ['OSM-n2', 1]]);
  assert.equal(stats.totalSites, 2);
  assert.match(await (await get('/postos/sem-foto')).text(), /Há 2 postos sem foto/);
  const xml = await (await get('/sitemap.xml')).text();
  const found = await (await get('/pesquisa?q=hotel')).text();
  for (const [id, shown] of [['EDP-C1', false], ['OSM-n1', false], ['EDP-O1', true], ['EST-w1', false], ['EST-w2', true]] as const) {
    assert.equal(xml.includes(`/${id}<`), shown, `sitemap ${id}`);
    assert.equal(found.includes(`/${id}"`), shown, `search ${id}`);
  }
  for (const id of ['EDP-C1', 'OSM-n1']) assert.equal((await get(`/postos/${id}`)).status, 200, id);
});
