// Locations: the import's pure part (scripts/lib/locations.ts), its SQL run
// on the real migrations, and the page and the API that read it back.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  checkDissolved, diffLocations, locationsSql, toLocationRows, type CurrentLocation, type FeedHub, type FeedStationArea,
} from '../scripts/lib/locations.ts';
import { tokenHash } from '../src/auth.ts';
import worker from '../src/index.ts';
import { CHANGES_SQL } from '../src/locationchanges.ts';
import { REDRAWN_SQL, confirmRedrawn } from '../src/locationaliases.ts';
import { forgetPhoto, photoUrls, placeMemoUrls, placeUrls, placesOfPhoto } from '../src/placecache.ts';
import { locationPreset } from '../public/codes.js';
import { carrierFor } from '../public/place.js';
import { d1 } from './d1.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const AT = '2000-01-02T00:00:00+00:00';

// A mall hub: a station area of two stations on floor -1, and a loose station.
const hub: FeedHub = {
  id: 'HUB-w100', name: 'Centro Comercial X', kind: 'mall', osm: { element: 'way/100' }, lat: 38.75, lon: -9.19,
  sites: ['EDP-LSB-00001', 'EDP-LSB-00002', 'CPW-LSB-00005'], stationAreas: ['EST-w200'], stalls: 1,
};
const area: FeedStationArea = {
  id: 'EST-w200', name: 'Centro Comercial X', osm: { element: 'way/200' }, lat: 38.7495, lon: -9.1905,
  sites: ['EDP-LSB-00001', 'EDP-LSB-00002'], hub: 'HUB-w100', level: '-1',
};
const feed = (h: FeedHub[] = [hub], a: FeedStationArea[] = [area]) => ({ hubs: h, stationAreas: a });

function world() {
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, code, operator, name, municipality, status, lat, lon, updated_at) VALUES
      ('EDP-LSB-00001', 'LSB-00001', 'EDP', 'CC X 1', 'Lisboa', 'active', 38.7495, -9.1905, '2000-01-01'),
      ('EDP-LSB-00002', 'LSB-00002', 'EDP', 'CC X 2', 'Lisboa', 'active', 38.7496, -9.1905, '2000-01-01'),
      ('CPW-LSB-00005', 'LSB-00005', 'Capwatt', 'LSB-00005', 'Lisboa', 'active', 38.75, -9.189, '2000-01-01'),
      ('EDP-PRT-00001', 'PRT-00001', 'EDP', 'Porto', 'Porto', 'active', 41.1, -8.6, '2000-01-01');
    INSERT INTO evses (station_id, point_id, connector, max_kw, status, dc, updated_at) VALUES
      ('EDP-LSB-00001', '1', 'CCS', 50, 'active', 1, '2000-01-01');
  `);
  return db;
}
const IDS = new Set(['EDP-LSB-00001', 'EDP-LSB-00002', 'CPW-LSB-00005', 'EDP-PRT-00001']);

function importInto(db: ReturnType<typeof d1>, f: Parameters<typeof toLocationRows>[0] = feed(), at = AT) {
  const rows = rowsOf(f);
  const current = db.sql.prepare('SELECT * FROM locations').all() as unknown as CurrentLocation[];
  const members = db.sql.prepare('SELECT id, location_id, area_id FROM stations WHERE location_id IS NOT NULL OR area_id IS NOT NULL')
    .all() as never;
  const d = diffLocations(rows, current, members, IDS);
  for (const s of locationsSql(d, at)) db.sql.exec(s);
  return d;
}

// The rows of a feed that has valid locations (throws on null or 'invalid').
const rowsOf = (f: Parameters<typeof toLocationRows>[0]) => {
  const r = toLocationRows(f);
  if (r === null || r === 'invalid') throw new Error(`no rows: ${r}`);
  return r;
};

test('a feed without locations touches nothing', () => {
  assert.equal(toLocationRows({}), null);
  assert.equal(toLocationRows({ hubs: [] }), null);
});

test('a station takes the hub as its location and keeps its station area', () => {
  const r = rowsOf(feed());
  const by = new Map(r.members.map((m) => [m.id, m]));
  assert.deepEqual(by.get('EDP-LSB-00001'), { id: 'EDP-LSB-00001', location_id: 'HUB-w100', area_id: 'EST-w200' });
  assert.deepEqual(by.get('CPW-LSB-00005'), { id: 'CPW-LSB-00005', location_id: 'HUB-w100', area_id: null });
  const a = r.locations.find((l) => l.id === 'EST-w200')!;
  assert.equal(a.hub_id, 'HUB-w100');
  assert.equal(a.floor, '-1');
  // Without a hub, the station area is the location.
  const alone = rowsOf(feed([], [{ ...area, hub: null }]));
  assert.equal(alone.members[0].location_id, 'EST-w200');
});

test('the import writes, then writes nothing on a rerun, then dissolves', () => {
  const db = world();
  const first = importInto(db);
  assert.equal(first.upsert.length, 2);
  assert.equal(first.members.length, 3);
  const again = importInto(db);
  assert.deepEqual([again.upsert.length, again.members.length, again.dissolved.length], [0, 0, 0]);
  // The hub leaves the model: dissolved, never deleted, and its stations lose it.
  const gone = importInto(db, feed([], [{ ...area, hub: null }]));
  assert.deepEqual(gone.dissolved, ['HUB-w100']);
  const hubRow = db.sql.prepare(`SELECT status FROM locations WHERE id = 'HUB-w100'`).get() as { status: string };
  assert.equal(hubRow.status, 'dissolved');
  const loose = db.sql.prepare(`SELECT location_id, area_id FROM stations WHERE id = 'CPW-LSB-00005'`).get();
  assert.deepEqual({ ...loose }, { location_id: null, area_id: null });
  const inArea = db.sql.prepare(`SELECT location_id FROM stations WHERE id = 'EDP-LSB-00001'`).get() as { location_id: string };
  assert.equal(inArea.location_id, 'EST-w200');
});

test('dissolving most locations at once is refused, also all of one level', () => {
  const none = { upsert: [], members: [], successors: [], revived: [], changes: [] };
  const areas = Array.from({ length: 100 }, (_, i) => ({ id: `EST-w${i}`, level: 'estacao', status: 'active' }) as CurrentLocation);
  const hubs = Array.from({ length: 20 }, (_, i) => ({ id: `HUB-w${i}`, level: 'hub', status: 'active' }) as CurrentLocation);
  const current = [...areas, ...hubs];
  assert.match(checkDissolved({ ...none, dissolved: areas.slice(0, 30).map((c) => c.id) }, current) ?? '', /refusing: 30 of 120 active locations/);
  assert.equal(checkDissolved({ ...none, dissolved: ['EST-w1', 'HUB-w1'] }, current), null);
  // Every hub at once: 20 of 120 locations, but all of the hubs (a model
  // built without the OSM places).
  assert.match(checkDissolved({ ...none, dissolved: hubs.map((c) => c.id) }, current) ?? '', /refusing: 20 of 20 active hubs/);
  // A schema 2 feed retired them: all of them may go, but the
  // check of the whole still holds.
  assert.equal(checkDissolved({ ...none, dissolved: hubs.map((c) => c.id) }, current, true), null);
  assert.match(checkDissolved({ ...none, dissolved: [...hubs, ...areas.slice(0, 10)].map((c) => c.id) }, current, true) ?? '',
    /refusing: 30 of 120 active locations/);
});

test('a schema 2 feed retires every hub', () => {
  assert.equal(rowsOf({ schema: 2, stationAreas: [] }).hubsRetired, true);
  assert.equal(rowsOf(feed()).hubsRetired, false);
  // Schema 1 without hubs is still an incomplete feed; schema 2 ignores hubs.
  assert.equal(toLocationRows({ schema: 1, stationAreas: [area] }), null);
  assert.equal(rowsOf({ schema: 2, stationAreas: [], hubs: [hub] }).locations.length, 0);
  const db = world();
  importInto(db);
  const d = importInto(db, { schema: 2, stationAreas: [{ ...area, hub: null }] });
  assert.deepEqual(d.dissolved, ['HUB-w100']);
  // Stations in a station area move to it; the loose one is in no location.
  assert.deepEqual(d.successors, [{ location_id: 'HUB-w100', successor_id: 'EST-w200' }]);
  const at = (id: string) => ({ ...db.sql.prepare('SELECT location_id, area_id FROM stations WHERE id = ?').get(id) as object });
  assert.deepEqual(at('EDP-LSB-00001'), { location_id: 'EST-w200', area_id: 'EST-w200' });
  assert.deepEqual(at('CPW-LSB-00005'), { location_id: null, area_id: null });
  const rows = db.sql.prepare('SELECT id, status, hub_id FROM locations ORDER BY id').all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [{ id: 'EST-w200', status: 'active', hub_id: null }, { id: 'HUB-w100', status: 'dissolved', hub_id: null }]);
});

test('a dissolved location keeps who took over, and loses it when it comes back', () => {
  const db = world();
  importInto(db);
  // The hub goes: its area becomes the location of two stations; the loose
  // one is in no location now.
  const gone = importInto(db, feed([], [{ ...area, hub: null }]));
  assert.deepEqual(gone.successors, [{ location_id: 'HUB-w100', successor_id: 'EST-w200' }]);
  const succ = () => db.sql.prepare('SELECT location_id, successor_id FROM location_successors').all().map((r) => ({ ...r }));
  assert.deepEqual(succ(), [{ location_id: 'HUB-w100', successor_id: 'EST-w200' }]);
  // A rerun writes nothing more.
  const again = importInto(db, feed([], [{ ...area, hub: null }]));
  assert.deepEqual([again.successors.length, again.revived.length, again.dissolved.length], [0, 0, 0]);
  // The hub comes back: active again, nothing took over.
  const back = importInto(db);
  assert.deepEqual(back.revived, ['HUB-w100']);
  assert.deepEqual(succ(), []);
});

test('each import lists the locations it changed, for moderators', async () => {
  const db = world();
  const T1 = '2000-01-02T00:00:00.000Z', T2 = '2000-01-03T00:00:00.000Z', T3 = '2000-03-01T00:00:00.000Z';
  const changes = (at: string) => db.sql.prepare('SELECT location_id, change FROM location_changes WHERE changed_at = ? ORDER BY location_id')
    .all(at).map((r) => ({ ...r }));
  importInto(db, feed(), T1);
  assert.deepEqual(changes(T1), [{ location_id: 'EST-w200', change: 'new' }, { location_id: 'HUB-w100', change: 'new' }]);
  // An unchanged rerun writes no line.
  assert.equal(importInto(db, feed(), T2).changes.length, 0);
  // The hub goes: dissolved, and its area takes the stations.
  importInto(db, feed([], [{ ...area, hub: null }]), T2);
  assert.deepEqual(changes(T2), [{ location_id: 'EST-w200', change: 'changed' }, { location_id: 'HUB-w100', change: 'dissolved' }]);
  // A station leaving an area the run does not otherwise touch.
  const d = importInto(db, feed([], [{ ...area, hub: null, sites: ['EDP-LSB-00001'] }]), T3);
  assert.deepEqual(d.changes, [{ location_id: 'EST-w200', change: 'stations' }]);
  // Lines older than 30 days went with that run.
  assert.deepEqual([changes(T1).length, changes(T2).length], [0, 0]);
  // The list reads in primary-key order, no sort and no scan of locations.
  const plan = db.sql.prepare(`EXPLAIN QUERY PLAN ${CHANGES_SQL}`).all().map((r) => String(r.detail)).join('\n');
  assert.doesNotMatch(plan, /TEMP B-TREE|SCAN l\b/);

  db.sql.exec(`INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('mod', 1, 'Mo', 'moderator', 'x', 'x'), ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES
      ('${await tokenHash('m')}', 'mod', 'x', '2999-01-01'), ('${await tokenHash('a')}', 'ana', 'x', '2999-01-01');`);
  const as = (t: string, path: string) => worker.fetch(new Request(SITE + path, { headers: { cookie: `__Host-oop_session=${t}` } }), { DB: db } as never, {} as never);
  const html = await (await as('m', '/admin/locais-mudados')).text();
  assert.match(html, /Import de 2000-03-01 00:00 UTC/);
  assert.match(html, /Ganharam ou perderam postos \(1\)/);
  assert.match(html, /href="\/locais\/EST-w200"/);
  assert.equal((await as('a', '/en/admin/changed-locations')).status, 403);
  assert.equal((await get(db, '/admin/locais-mudados')).status, 302);
});

test('a station area redrawn in OSM: a moderator confirms it, the old id answers 301', async () => {
  const db = world();
  importInto(db, feed([], [{ ...area, hub: null }]), '2000-01-02T00:00:00.000Z');
  const PHOTO = '00000000-0000-4000-8000-000000000001';
  db.sql.exec(`INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('mod', 1, 'Mo', 'moderator', 'x', 'x'), ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES
      ('${await tokenHash('m')}', 'mod', 'x', '2999-01-01'), ('${await tokenHash('a')}', 'ana', 'x', '2999-01-01');
    INSERT INTO photos (id, station_id, location_id, part, uploader_id, panoramax_set, panoramax_id, credit, status, created_at, approved_at) VALUES
      ('${PHOTO}', 'EDP-LSB-00001', 'EST-w200', 'entrance', 'ana', 's', 'p', 'Ana', 'published', 'x', 'x');`);
  // Drawn again: a new element, the same two stations.
  const redrawn = { ...area, id: 'EST-w300', osm: { element: 'way/300' }, hub: null };
  const d = importInto(db, feed([], [redrawn]), '2000-01-03T00:00:00.000Z');
  assert.deepEqual(d.successors, [{ location_id: 'EST-w200', successor_id: 'EST-w300' }]);
  const candidates = () => db.sql.prepare(REDRAWN_SQL).all().map((r) => [r.old_id, r.new_id]);
  assert.deepEqual(candidates(), [['EST-w200', 'EST-w300']]);
  // From location_successors (dissolved locations only), each location by primary key.
  const plan = db.sql.prepare(`EXPLAIN QUERY PLAN ${REDRAWN_SQL}`).all().map((r) => String(r.detail)).join('\n');
  assert.doesNotMatch(plan, /SCAN (d|n)\b/);

  const env = { DB: db, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 'c' } as never;
  const purges: string[][] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    if (url.includes('/purge_cache')) purges.push(JSON.parse(String(init!.body)).files);
    return new Response('{}');
  };
  const post = (cookie: string, fields: Record<string, string>, origin = SITE) => confirmRedrawn(new Request(`${SITE}/admin/local-alias`, {
    method: 'POST', headers: { origin, cookie: `__Host-oop_session=${cookie}` }, body: new URLSearchParams({ lang: 'pt', ...fields }),
  }), env, fetcher);
  const as = (t: string, path: string) => worker.fetch(new Request(SITE + path, { headers: { cookie: `__Host-oop_session=${t}` } }), env, {} as never);
  assert.match(await (await as('m', '/admin/fila?tipo=postos')).text(), /É o mesmo local/);
  assert.doesNotMatch(await (await as('m', '/admin/locais-mudados')).text(), /É o mesmo local/);
  assert.equal((await post('a', { old: 'EST-w200', new: 'EST-w300' })).status, 403);
  assert.equal((await post('m', { old: 'EST-w200', new: 'EST-w300' }, 'https://evil.test')).status, 403);
  assert.match((await post('m', { old: 'EST-w200', new: 'HUB-w100' })).headers.get('location') ?? '', /alias=stale/);
  // Dissolved between the check and the write: refused, and nothing moves.
  const prepare = db.prepare;
  db.prepare = ((q: string) => {
    if (q.startsWith('INSERT INTO location_aliases')) db.sql.exec(`UPDATE locations SET status = 'dissolved' WHERE id = 'EST-w300'`);
    return prepare(q);
  }) as typeof prepare;
  assert.match((await post('m', { old: 'EST-w200', new: 'EST-w300' })).headers.get('location') ?? '', /alias=stale/);
  db.prepare = prepare;
  assert.equal(db.sql.prepare(`SELECT location_id FROM photos WHERE id = ?`).get(PHOTO)!.location_id, 'EST-w200');
  db.sql.exec(`UPDATE locations SET status = 'active' WHERE id = 'EST-w300'`);
  // The new area sits in a hub: the hub's JSON carries its areas' photos.
  db.sql.exec(`UPDATE locations SET hub_id = 'HUB-w100' WHERE id = 'EST-w300'`);
  const ok = await post('m', { old: 'EST-w200', new: 'EST-w300' });
  assert.match(ok.headers.get('location') ?? '', /alias=ok#redesenhados/);
  // Both locations' and the hub's cached memos go in one request; the refusals
  // before purged nothing (src/placecache.ts). /api/v1/photos.json is served
  // from R2 and refreshed by the hourly cron.
  const memo = (k: string) => `${SITE}/__memo/${encodeURIComponent(k)}`;
  assert.deepEqual(purges, [[memo('location/EST-w200'), memo('location/EST-w300'), memo('location/HUB-w100'),
    ...['EST-w200', 'EST-w300'].flatMap((id) => [3, 20, 50].map((n) => memo(`comments/local/${id}/${n}`)))]]);
  assert.deepEqual(candidates(), []);
  const ph = db.sql.prepare(`SELECT location_id, part FROM photos WHERE id = ?`).get(PHOTO) as Record<string, string>;
  assert.deepEqual({ ...ph }, { location_id: 'EST-w300', part: 'entrance' });
  // A second confirmation is stale.
  assert.match((await post('m', { old: 'EST-w200', new: 'EST-w300' })).headers.get('location') ?? '', /alias=stale/);

  const page = await get(db, '/locais/EST-w200');
  assert.deepEqual([page.status, page.headers.get('location')], [301, '/locais/EST-w300']);
  const api = await get(db, '/api/v1/locations/EST-w200');
  assert.deepEqual([api.status, api.headers.get('location')], [301, '/api/v1/locations/EST-w300']);
  // Back in the model: the alias goes, the page is its own again.
  importInto(db, feed([], [{ ...area, hub: null }, { ...redrawn, sites: [] }]), '2000-01-04T00:00:00.000Z');
  assert.equal((await get(db, '/locais/EST-w200')).status, 200);
});

test('a station area redrawn inside a hub: its successor is the new area, not the hub', () => {
  const db = world();
  importInto(db);
  const d = importInto(db, feed([{ ...hub, stationAreas: ['EST-w300'] }], [{ ...area, id: 'EST-w300', osm: { element: 'way/300' } }]));
  assert.deepEqual(d.successors, [{ location_id: 'EST-w200', successor_id: 'EST-w300' }]);
});

const get = (db: ReturnType<typeof d1>, path: string) => worker.fetch(new Request(SITE + path), { DB: db } as never, {} as never);

test('the API and the page show a hub with its zones', async () => {
  const db = world();
  importInto(db);
  const r = await get(db, '/api/v1/locations/HUB-w100');
  assert.equal(r.status, 200);
  const body = await r.json() as Record<string, any>;
  assert.equal(body.level, 'hub');
  assert.equal(body.stallsNotInNap, 1);
  assert.deepEqual(body.stationAreas.map((a: { id: string; stations: string[] }) => [a.id, a.stations]),
    [['EST-w200', ['EDP-LSB-00001', 'EDP-LSB-00002']]]);
  assert.deepEqual(body.stations.map((s: { id: string }) => s.id).sort(), ['CPW-LSB-00005', 'EDP-LSB-00001', 'EDP-LSB-00002']);

  const page = await (await get(db, '/locais/HUB-w100')).text();
  assert.match(page, /Centro Comercial X/);
  assert.match(page, /<h2>Zonas<\/h2>/);
  assert.match(page, /Outros postos no local/);
  assert.match(page, /href="\/locais\/EST-w200"/);
  const en = await get(db, '/en/locations/EST-w200');
  assert.equal(en.status, 200);
  assert.match(await en.text(), /Part of <a href="\/en\/locations\/HUB-w100">/);
});

test('a hub without station areas lists its stations under «Postos», each with its main photo', async () => {
  const db = world();
  importInto(db, feed([{ ...hub, stationAreas: [] }], []));
  db.sql.exec(`INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO photos (id, station_id, uploader_id, panoramax_set, panoramax_id, credit, status, created_at, approved_at) VALUES
      ('00000000-0000-4000-8000-000000000003', 'EDP-LSB-00001', 'ana', 's', 'pm', 'Ana', 'published', 'x', 'x');
    INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at) VALUES
      ('EDP-LSB-00001', 'EDP-LSB-00001', '00000000-0000-4000-8000-000000000003', 'x', 'x');`);
  const page = await (await get(db, '/locais/HUB-w100')).text();
  assert.doesNotMatch(page, /<h2>Zonas<\/h2>/);
  assert.doesNotMatch(page, /Outros postos no local/);
  // One of its stations has a photo: the title says so.
  assert.match(page, /<title>[^<]+: fotos dos postos de carregamento · /);
  assert.match(page, /<h2>Postos<\/h2>/);
  // The station's static thumbnail, linked to the station, with its credit.
  assert.match(page, /<a href="\/postos\/EDP-LSB-00001"><img src="https:\/\/pictures\.ocarroeletrico\.com\/EDP-LSB-00001\.thumb\.jpg\?v=00000000"/);
  assert.match(page, /Foto de <a href="\/p\/00000000-0000-4000-8000-000000000003"><span lang="">Ana<\/span><\/a>/);
  // Not the location's overview: that one is still missing.
  assert.match(page, /Ainda não há uma vista geral deste local\./);
  assert.match(page, /<div class="no-photo" aria-hidden="true">sem foto<\/div>/);
  const body = await (await get(db, '/api/v1/locations/HUB-w100')).json() as Record<string, any>;
  assert.equal(body.photo, null);
  assert.equal(body.stations.find((s: { id: string }) => s.id === 'EDP-LSB-00001').hasPhoto, true);
});

test('the location page shows how to find the chargers apart, and the photos still missing', async () => {
  const db = world();
  importInto(db);
  let page = await (await get(db, '/locais/EST-w200')).text();
  assert.match(page, /Fotos que faltam: Vista geral, Entrada, Sinalética\./);
  assert.doesNotMatch(page, /Como encontrar os carregadores/);
  db.sql.exec(`INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO photos (id, station_id, location_id, part, uploader_id, panoramax_set, panoramax_id, credit, status, created_at, approved_at) VALUES
      ('00000000-0000-4000-8000-000000000002', 'EDP-LSB-00001', 'EST-w200', 'entrance', 'ana', 's', 'pe', 'Ana', 'published', 'x', 'x');`);
  page = await (await get(db, '/locais/EST-w200')).text();
  assert.match(page, /<h3>Como encontrar os carregadores<\/h3>\s*<ul class="external-list"[^>]*>\s*<li>\s*<figure class="external-photo">\s*<a href="\/p\/00000000-0000-4000-8000-000000000002"/);
  assert.match(page, /Fotos que faltam: Vista geral, Sinalética\./);
  // A dissolved location takes no photos: no list.
  importInto(db, feed([], []));
  assert.doesNotMatch(await (await get(db, '/locais/EST-w200')).text(), /Fotos que faltam/);
});

test('a hub brings its station areas\' photos; a location page previews its overview', async () => {
  const db = world();
  importInto(db);
  db.sql.exec(`INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO photos (id, station_id, location_id, part, uploader_id, panoramax_set, panoramax_id, credit, status, created_at, approved_at) VALUES
      ('00000000-0000-4000-8000-000000000004', 'EDP-LSB-00001', 'EST-w200', 'overview', 'ana', 's', 'po', 'Ana', 'published', 'x', '2'),
      ('00000000-0000-4000-8000-000000000005', 'EDP-LSB-00001', 'EST-w200', 'signs', 'ana', 's', 'ps', 'Ana', 'published', 'x', '3');
    INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at) VALUES
      ('EST-w200', 'EDP-LSB-00001', '00000000-0000-4000-8000-000000000004', 'x', 'x');`);
  const hubBody = await (await get(db, '/api/v1/locations/HUB-w100')).json() as Record<string, any>;
  const zone = hubBody.stationAreas[0];
  // The hub's page does not show its zone's photos, so its title does not promise any.
  assert.match(await (await get(db, '/locais/HUB-w100')).text(), /<title>[^<:]+: postos de carregamento · /);
  assert.match(await (await get(db, '/locais/EST-w200')).text(), /<title>[^<:]+: fotos dos postos de carregamento · /);
  assert.equal(zone.photo.target, 'EST-w200');
  assert.equal(zone.photo.photoId, '00000000-0000-4000-8000-000000000004');
  assert.equal(zone.photo.sizes.thumb.url, 'https://pictures.ocarroeletrico.com/EST-w200.thumb.jpg');
  // The main photo is not repeated among the others.
  assert.deepEqual(zone.photos.map((p: { id: string }) => p.id), ['00000000-0000-4000-8000-000000000005']);
  assert.equal(hubBody.photo, null);
  // The area's own JSON has no areas.
  const areaBody = await (await get(db, '/api/v1/locations/EST-w200')).json() as Record<string, any>;
  assert.equal(areaBody.photo.photoId, '00000000-0000-4000-8000-000000000004');
  assert.deepEqual(areaBody.stationAreas, []);
  // The overview is the link preview of the location's page; a hub without one keeps the default.
  const page = await (await get(db, '/locais/EST-w200')).text();
  assert.match(page, /<meta property="og:image" content="https:\/\/pictures\.ocarroeletrico\.com\/EST-w200\.jpg\?v=00000000">/);
  assert.match(page, /<meta name="twitter:card" content="summary_large_image">/);
  assert.match(await (await get(db, '/locais/HUB-w100')).text(), /og:image" content="https:\/\/olhaoposto\.ocarroeletrico\.com\/icon-512\.png"/);
});

test('the overview\'s OSM tag goes on the location\'s area, not on a station', async () => {
  const db = world();
  importInto(db);
  const PHOTO = '00000000-0000-4000-8000-000000000006';
  db.sql.exec(`UPDATE stations SET osm_ref = 'node/1' WHERE id = 'EDP-LSB-00001';
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO photos (id, station_id, location_id, part, uploader_id, panoramax_set, panoramax_id, credit, status, created_at, approved_at) VALUES
      ('${PHOTO}', 'EDP-LSB-00001', 'EST-w200', 'overview', 'ana', 's', 'pano-loc', 'Ana', 'published', 'x', '2');`);
  // No main photo yet: no tag.
  assert.doesNotMatch(await (await get(db, '/locais/EST-w200')).text(), /panoramax=|\/viewer\?/);
  db.sql.exec(`INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at) VALUES ('EST-w200', 'EDP-LSB-00001', '${PHOTO}', 'x', 'x');`);
  const page = await (await get(db, '/locais/EST-w200')).text();
  assert.match(page, /<code id="osm-tag">panoramax=pano-loc<\/code>/);
  assert.match(page, /id="copy-status"/);
  assert.match(page, /href="https:\/\/panoramax\.ocarroeletrico\.com\/viewer\?focus=map&amp;map=19\/[-\d.]+\/[-\d.]+&amp;pic=pano-loc&amp;lang=pt">A foto principal no mapa do Panoramax/);
  assert.match(page, /href="https:\/\/www\.openstreetmap\.org\/edit\?editor=id&amp;way=200">Abrir a área no editor iD/);
  // The credit page of the same photo: the area's element, never the station's node.
  const credit = await (await get(db, `/p/${PHOTO}`)).text();
  assert.match(credit, /panoramax=pano-loc/);
  assert.match(credit, /edit\?editor=id&amp;way=200/);
  assert.doesNotMatch(credit, /node=1/);
  // A dissolved location: no tag to add.
  importInto(db, feed([], []));
  assert.doesNotMatch(await (await get(db, '/locais/EST-w200')).text(), /id="osm-tag"/);
  assert.doesNotMatch(await (await get(db, `/p/${PHOTO}`)).text(), /id="osm-tag"/);
});

test('a station says where it is; unknown and malformed ids are 404', async () => {
  const db = world();
  importInto(db);
  const st = await (await get(db, '/api/v1/stations/CPW-LSB-00005')).json() as Record<string, any>;
  assert.equal(st.location.id, 'HUB-w100');
  assert.equal(st.location.name, 'Centro Comercial X');
  const none = await (await get(db, '/api/v1/stations/EDP-PRT-00001')).json() as Record<string, any>;
  assert.equal(none.location, null);
  assert.match(await (await get(db, '/postos/CPW-LSB-00005')).text(), /Fica em <a href="\/locais\/HUB-w100">/);
  assert.equal((await get(db, '/api/v1/locations/HUB-w999')).status, 404);
  assert.equal((await get(db, '/locais/not-an-id')).status, 404);
});

test('a station\'s JSON brings the photos of its location apart from its own', async (t) => {
  const db = world();
  importInto(db, feed([], [{ ...area, hub: null }]));
  const photo = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  db.sql.exec(`INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO photos (id, station_id, location_id, part, uploader_id, panoramax_set, panoramax_id, credit, status, created_at, approved_at) VALUES
      ('${photo(1)}', 'EDP-LSB-00001', 'EST-w200', 'overview', 'ana', 's', 'p1', 'Ana', 'published', 'x', '1'),
      ('${photo(2)}', 'EDP-LSB-00001', 'EST-w200', 'signs', 'ana', 's', 'p2', 'Ana', 'published', 'x', '2'),
      ('${photo(3)}', 'EDP-LSB-00001', NULL, NULL, 'ana', 's', 'p3', 'Ana', 'published', 'x', '3');
    INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at) VALUES
      ('EST-w200', 'EDP-LSB-00001', '${photo(1)}', 'x', 'x');`);
  // The Cache API is not in Node: a Map stands in for caches.default.
  const kept = new Map<string, string>();
  (globalThis as { caches?: unknown }).caches = { default: {
    async match(r: Request) { const v = kept.get(r.url); return v === undefined ? undefined : new Response(v); },
    async put(r: Request, res: Response) { kept.set(r.url, await res.text()); },
  } };
  t.after(() => { delete (globalThis as { caches?: unknown }).caches; });
  const body = async (path: string) => await (await get(db, `/api/v1/${path}`)).json() as Record<string, any>;
  const ids = (list: { id: string }[]) => list.map((p) => p.id);

  // The second station has no photo: its own stay empty, the location's show.
  const other = await body('stations/EDP-LSB-00002');
  assert.equal(other.photo, null);
  assert.deepEqual(other.photos, []);
  assert.equal(other.location.photo.photoId, photo(1));
  assert.deepEqual(ids(other.location.photos), [photo(2)]);
  // The same objects as the location's own JSON.
  const at = await body('locations/EST-w200');
  assert.deepEqual([other.location.photo, other.location.photos], [at.photo, at.photos]);
  // The first one's own photo is not repeated there, nor the other way round.
  const first = await body('stations/EDP-LSB-00001');
  assert.deepEqual(ids(first.photos), [photo(3)]);
  assert.deepEqual(ids(first.location.photos), [photo(2)]);

  // A location photo taken at the first station is hidden: the purge of its
  // places is enough for the second station, whose own copy is still kept.
  db.sql.exec(`UPDATE photos SET status = 'hidden' WHERE id = '${photo(2)}'`);
  for (const url of placeUrls(await placesOfPhoto({ DB: db } as never, photo(2)))) kept.delete(url);
  assert.ok(kept.has(`${SITE}/__memo/${encodeURIComponent('station/EDP-LSB-00002')}`));
  assert.deepEqual((await body('stations/EDP-LSB-00002')).location.photos, []);

  // A station outside any location still says null.
  assert.equal((await body('stations/EDP-PRT-00001')).location, null);
});

test('a photo of a station area purges its station, its area and the hub (src/placecache.ts)', async () => {
  const db = world();
  importInto(db);
  db.sql.exec(`INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO photos (id, station_id, location_id, part, uploader_id, panoramax_set, panoramax_id, credit, status, created_at, approved_at) VALUES
      ('00000000-0000-4000-8000-000000000006', 'EDP-LSB-00001', 'EST-w200', 'overview', 'ana', 's', 'po', 'Ana', 'published', 'x', 'x');`);
  const env = { DB: db } as never;
  const urls = placeUrls(await placesOfPhoto(env, '00000000-0000-4000-8000-000000000006'));
  const memo = (k: string) => `${SITE}/__memo/${encodeURIComponent(k)}`;
  assert.deepEqual(urls.sort(), [
    memo('credit/00000000-0000-4000-8000-000000000006'), memo('location/EST-w200'), memo('location/HUB-w100'), memo('station/EDP-LSB-00001'),
  ].sort());
  assert.deepEqual(placeUrls(await placesOfPhoto(env, 'nope')), []);
  // Deduplicates repeated ids.
  assert.deepEqual(placeMemoUrls({ stations: ['A', null, 'A'], locations: ['L'] }), [memo('station/A'), memo('location/L')]);
});

test('forgetPhoto purges the places, credit page, home recent and /api/v1/main-photos in one request', async () => {
  const db = world();
  importInto(db);
  db.sql.exec(`INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO photos (id, station_id, location_id, part, uploader_id, panoramax_set, panoramax_id, credit, status, created_at, approved_at) VALUES
      ('00000000-0000-4000-8000-000000000007', 'CPW-LSB-00005', NULL, 'overview', 'ana', 's', 'po', 'Ana', 'published', 'x', 'x');`);
  const memo = (k: string) => `${SITE}/__memo/${encodeURIComponent(k)}`;
  const purges: string[][] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    if (url.includes('/purge_cache')) purges.push(JSON.parse(String(init!.body)).files);
    return new Response('{}');
  };
  const env = { DB: db, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 'c' } as never;
  await forgetPhoto(env, '00000000-0000-4000-8000-000000000007', fetcher);
  assert.equal(purges.length, 1);
  assert.deepEqual(purges[0], photoUrls(await placesOfPhoto(env, '00000000-0000-4000-8000-000000000007')));
  assert.ok(purges[0].includes(memo('main-photos')));
  assert.ok(purges[0].includes(memo('station/CPW-LSB-00005')));
  // An approval leaves /api/v1/photos.json and /sitemap.xml to their R2 cron
  // copies: only takedowns purge them immediately (src/exports.ts).
  assert.ok(!purges[0].includes(`${SITE}/sitemap.xml`));
  assert.ok(!purges[0].includes(`${SITE}/api/v1/photos.json`));
  assert.ok(purges[0].includes(memo('credit/00000000-0000-4000-8000-000000000007')));
});

test('the location page sends to the upload page with that exact location', async () => {
  const db = world();
  importInto(db);
  const hubPage = await (await get(db, '/locais/HUB-w100')).text();
  assert.match(hubPage, /<a href="\/enviar\?local=HUB-w100">Enviar uma foto do local<\/a>/);
  assert.match(hubPage, /<h3><a href="\/locais\/EST-w200">[\s\S]*?<\/h3>\s*<p><a href="\/enviar\?local=EST-w200">Enviar uma foto desta zona<\/a><\/p>/);
  assert.doesNotMatch(hubPage, /\?posto=/);
  const en = await (await get(db, '/en/locations/EST-w200')).text();
  assert.match(en, /<a href="\/en\/upload\?local=EST-w200">Send a photo of the location<\/a>/);
  assert.doesNotMatch(en, /Send a photo of this zone/);
  // A dissolved location takes no photos.
  importInto(db, feed([], []));
  assert.doesNotMatch(await (await get(db, '/locais/HUB-w100')).text(), /\?local=/);
});

test('?local= on the upload page: the API body gives the location, its stations and the one to send with', async () => {
  const db = world();
  importInto(db);
  const body = async (path: string) => await (await get(db, path)).json() as any;
  const zone = locationPreset(await body('/api/v1/locations/EST-w200'))!;
  assert.equal(zone.id, 'EST-w200');
  assert.equal(zone.level, 'stationArea');
  assert.deepEqual([...zone.stations].sort(), ['EDP-LSB-00001', 'EDP-LSB-00002']);
  assert.ok(zone.stations.has(zone.carrier));
  const whole = locationPreset(await body('/api/v1/locations/HUB-w100'))!;
  assert.equal(whole.level, 'hub');
  assert.equal(whole.stations.size, 3);

  // «Local» from a station: its JSON names the hub, sent with that station
  // unless the photo was taken nearer to another one of the hub's.
  const { location } = await body('/api/v1/stations/EDP-LSB-00001');
  assert.equal(location.id, 'HUB-w100');
  assert.equal(carrierFor(whole, [{ id: 'EDP-PRT-00001' }, { id: 'CPW-LSB-00005' }, { id: 'EDP-LSB-00001' }]), 'CPW-LSB-00005');
  assert.equal(carrierFor(whole, [{ id: 'EDP-PRT-00001' }]), whole.carrier);
  assert.equal((await body('/api/v1/stations/EDP-PRT-00001')).location, null);

  // In service first.
  const closed = await body('/api/v1/locations/EST-w200');
  closed.stations[0].status = 'missing_from_nap';
  assert.equal(locationPreset(closed)!.carrier, closed.stations[1].id);
  // Unknown (the API's 404 reaches the page as null) and dissolved: as if absent.
  assert.equal(locationPreset(null), null);
  importInto(db, feed([], []));
  assert.equal(locationPreset(await body('/api/v1/locations/EST-w200')), null);
});

test('a location without finite coordinates or an integer stall count: the feed touches no location', () => {
  // Dropping only that row would read as the location gone and dissolve it.
  assert.equal(toLocationRows(feed([hub, { ...hub, id: 'HUB-w101', lat: Number.NaN }])), 'invalid');
  assert.equal(toLocationRows(feed([hub, { ...hub, id: 'HUB-w102', stalls: '<b>' as never }])), 'invalid');
  assert.equal(toLocationRows(feed([hub], [area, { ...area, id: 'EST-w201', lon: '1' as never }])), 'invalid');
  assert.deepEqual(rowsOf(feed()).locations.map((l) => l.id).sort(), ['EST-w200', 'HUB-w100']);
});
