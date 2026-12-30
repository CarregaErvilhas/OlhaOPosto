import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  checkConstructionMissing, constructionSql, diffConstruction, mergeStatements, toConstructionRows,
  type CurrentRow, type FeedPlanned,
} from '../scripts/lib/construction.ts';
import { autoMerge, osmElement } from '../src/merge.ts';
import { d1 } from './d1.ts';

const planned = (id: string, extra: Partial<FeedPlanned> = {}): FeedPlanned => ({
  id, osm: { element: osmElement(id) }, lifecycle: 'construction', codes: ['ALM-00114', 'ALM-00155'],
  name: 'ALM-00114/155', operator: 'Mota-Engil', city: 'Almada', region: 'CONT', lat: 38.67, lon: -9.16, ...extra,
});
const current = (r: ReturnType<typeof toConstructionRows>[number], status = 'active'): CurrentRow =>
  ({ ...r, status });
const napAt = (id: string, element: string | null, code: string | null, status = 'active') =>
  ({ id, status, code, osm_ref: element });

test('osmElement reads the feed id; anything else is not one', () => {
  assert.equal(osmElement('OSM-w1551836005'), 'way/1551836005');
  assert.equal(osmElement('OSM-n42'), 'node/42');
  assert.equal(osmElement('OSM-r42'), null);
  assert.equal(osmElement('EZC-AMD-00051'), null);
});

test('planned ones are not imported; codes are cleaned; odd ids are skipped', () => {
  const rows = toConstructionRows([
    planned('OSM-w1'),
    planned('OSM-w2', { lifecycle: 'planned' }),
    planned('OSM-w3', { codes: [' alm-00001 ', 'ALM-00001', 'not a code'] }),
    planned('OSM-r4'),
    planned('OSM-w5', { osm: { element: 'way/6' } }),
    planned('OSM-w1'),
    planned('OSM-w7', { codes: [] }),
  ]);
  assert.deepEqual(rows.map((r) => r.id), ['OSM-w1', 'OSM-w3', 'OSM-w7']);
  assert.deepEqual(rows[0], {
    id: 'OSM-w1', code: 'ALM-00114', codes: 'ALM-00114 ALM-00155', operator: 'Mota-Engil',
    name: 'ALM-00114/155', address: null, municipality: 'Almada', region: 'CONT', lat: 38.67, lon: -9.16, osm_ref: 'way/1',
    lifecycle: 'construction', osm_stalls: null, access: null, source: 'osm', near_osm: null,
  });
  assert.equal(rows[1].codes, 'ALM-00001');
  assert.equal(rows[2].codes, null);
});

test('autoMerge: same element and a matching code, or no codes to compare', () => {
  const c = { osm_ref: 'way/1', codes: 'ALM-00114 ALM-00155' };
  assert.equal(autoMerge(c, { osm_ref: 'way/1', code: 'ALM-00155' }), true);
  assert.equal(autoMerge(c, { osm_ref: 'way/1', code: 'ALM-00999' }), false);
  assert.equal(autoMerge(c, { osm_ref: 'way/2', code: 'ALM-00114' }), false);
  assert.equal(autoMerge({ osm_ref: 'way/1', codes: null }, { osm_ref: 'way/1', code: 'X' }), true);
  assert.equal(autoMerge({ osm_ref: null, codes: null }, { osm_ref: null, code: null }), false);
});

test('MOBI- is part of the code: FIG-00002 is another station', () => {
  const [a] = toConstructionRows([planned('OSM-w1', { codes: ['mobi-fig-00002', 'MOBI-FIG-00003', 'MOBI-1'] })]);
  assert.deepEqual([a.code, a.codes], ['MOBI-FIG-00002', 'MOBI-FIG-00002 MOBI-FIG-00003']);
  const merges = (code: string) => diffConstruction([a], [current(a)], [napAt('X-1', 'way/1', code)]).merges;
  assert.deepEqual(merges('FIG-00002'), []);
  assert.deepEqual(merges('MOBI-FIG-00002'), [{ from: 'OSM-w1', to: 'X-1' }]);
});

test('new, changed, back and missing stations under construction', () => {
  const [a, b, c, e] = toConstructionRows([planned('OSM-w1'), planned('OSM-w2'), planned('OSM-w3'), planned('OSM-w5')]);
  const cur = [current(a), current({ ...b, name: 'old' }), current(c, 'missing_from_osm'),
    current(toConstructionRows([planned('OSM-w4')])[0])];
  const d = diffConstruction([a, b, c, e], cur, []);
  assert.deepEqual(d.upsert.map((r) => r.id), ['OSM-w2', 'OSM-w3', 'OSM-w5']);
  assert.deepEqual(d.missing, ['OSM-w4']);
  assert.deepEqual(d.merges, []);
});

test('the merge runs on every station under construction in D1, also those gone from the feed', () => {
  const [a, b] = toConstructionRows([planned('OSM-w1'), planned('OSM-w2')]);
  const cur = [current(a), current(b, 'missing_from_osm'), current({ ...b, id: 'OSM-w3', osm_ref: 'way/3' }, 'merged')];
  const nap = [napAt('MOT-ALM-00114', 'way/1', 'ALM-00114'), napAt('MOT-ALM-00155', 'way/2', 'ALM-00155'),
    napAt('MOT-ALM-00999', 'way/3', 'ALM-00114')];
  // The feed still lists OSM-w1 (the 30 m rule may lag): it merges anyway.
  const d = diffConstruction([a], cur, nap);
  assert.deepEqual(d.merges, [{ from: 'OSM-w1', to: 'MOT-ALM-00114' }, { from: 'OSM-w2', to: 'MOT-ALM-00155' }]);
  assert.deepEqual(d.upsert, []);
  assert.deepEqual(d.missing, []);
});

test('no automatic merge on a code mismatch, two candidates or an inactive NAP station', () => {
  const [a, b, c] = toConstructionRows([planned('OSM-w1'), planned('OSM-w2'), planned('OSM-w3')]);
  const d = diffConstruction([a, b, c], [current(a), current(b), current(c)], [
    napAt('X-1', 'way/1', 'ALM-00999'),
    napAt('X-2', 'way/2', 'ALM-00114'), napAt('X-3', 'way/2', 'ALM-00155'),
    napAt('X-4', 'way/3', 'ALM-00114', 'missing_from_nap'),
  ]);
  assert.deepEqual(d.merges, []);
});

test('a new site whose OSM element an active NAP station carries is not added', () => {
  const [a, b, c] = toConstructionRows([planned('OSM-w1'), planned('OSM-w2', { codes: [] }), planned('OSM-w3')]);
  const nap = [napAt('X-1', 'way/1', 'ALM-00114'), napAt('X-2', 'way/2', 'A'), napAt('X-3', 'way/2', 'B'),
    napAt('X-4', 'way/3', 'ALM-00999')];
  // A match, two NAP stations on one element, a code mismatch: all already open.
  const d = diffConstruction([a, b, c], [], nap);
  assert.deepEqual(d.upsert, []);
  // What is asked about it goes to the NAP station, when it is known which.
  assert.deepEqual(d.same, [{ from: 'OSM-w1', to: 'X-1' }]);
  assert.deepEqual(diffConstruction([a], [], [napAt('X-5', 'way/1', 'ALM-00114', 'missing_from_nap')]).upsert.map((r) => r.id), ['OSM-w1']);
});

test('a feed without the planned array adds and drops nothing, but still merges', () => {
  const [a, b] = toConstructionRows([planned('OSM-w1'), planned('OSM-w2')]);
  const d = diffConstruction(null, [current(a), current(b)], [napAt('X-1', 'way/1', 'ALM-00114')]);
  assert.deepEqual(d, { upsert: [], missing: [], merges: [{ from: 'OSM-w1', to: 'X-1' }] });
});

test('the guard refuses to drop over half of ten or more', () => {
  const rows = toConstructionRows(Array.from({ length: 12 }, (_, i) => planned(`OSM-w${i + 1}`)));
  const cur = rows.map((r) => current(r));
  assert.match(checkConstructionMissing(diffConstruction(rows.slice(0, 5), cur, []), cur) ?? '', /refusing: 7 of 12/);
  assert.equal(checkConstructionMissing(diffConstruction(rows.slice(0, 7), cur, []), cur), null);
});

// The SQL the import writes, run on the real schema.
test('constructionSql: upsert, missing and merge on the real schema', () => {
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, code, name, lat, lon, osm_ref, updated_at) VALUES ('MOT-ALM-00114', 'ALM-00114', 'Almada', 38.67, -9.16, 'way/1', 'x');
    INSERT INTO users (id, osm_uid, osm_name, created_at, last_login_at) VALUES ('u', 1, 'ana', 'x', 'x');`);
  const [a, b] = toConstructionRows([planned('OSM-w1'), planned('OSM-w2')]);
  for (const s of constructionSql({ upsert: [a, b], missing: [], merges: [] }, 't1')) db.sql.exec(s);
  db.sql.exec(`INSERT INTO photos (id, station_id, uploader_id, panoramax_id, status, created_at) VALUES
    ('p1', 'OSM-w1', 'u', 'pano-1', 'published', 'x'), ('p2', 'OSM-w1', 'u', NULL, 'failed', 'x');
    INSERT INTO station_aliases (old_id, new_id, created_at) VALUES ('OSM-w2', 'OSM-w1', 'x');`);
  const sql = constructionSql({ upsert: [{ ...b, name: 'Novo' }], missing: [], merges: [{ from: 'OSM-w1', to: 'MOT-ALM-00114' }] }, 't2');
  for (const s of sql) db.sql.exec(s);
  const rows = db.sql.prepare('SELECT id, source, status, name, codes FROM stations ORDER BY id').all();
  assert.deepEqual(rows.map((r) => ({ ...r })), [
    { id: 'MOT-ALM-00114', source: 'nap', status: 'active', name: 'Almada', codes: null },
    { id: 'OSM-w1', source: 'osm', status: 'merged', name: 'ALM-00114/155', codes: 'ALM-00114 ALM-00155' },
    { id: 'OSM-w2', source: 'osm', status: 'active', name: 'Novo', codes: 'ALM-00114 ALM-00155' },
  ]);
  assert.deepEqual(db.sql.prepare('SELECT id, station_id, site_tag_old FROM photos ORDER BY id').all().map((r) => ({ ...r })), [
    { id: 'p1', station_id: 'MOT-ALM-00114', site_tag_old: 'OSM-w1' },
    { id: 'p2', station_id: 'MOT-ALM-00114', site_tag_old: null },
  ]);
  assert.equal((db.sql.prepare('SELECT new_id FROM station_aliases WHERE old_id = ?').get('OSM-w1') as { new_id: string }).new_id, 'MOT-ALM-00114');
  // The alias that pointed at OSM-w1 follows it, still one hop.
  assert.equal((db.sql.prepare('SELECT new_id FROM station_aliases WHERE old_id = ?').get('OSM-w2') as { new_id: string }).new_id, 'MOT-ALM-00114');
  // A merged station never comes back, and a NAP row is never overwritten.
  for (const s of constructionSql({ upsert: [a, { ...a, id: 'MOT-ALM-00114' }], missing: ['OSM-w2'], merges: [] }, 't3')) db.sql.exec(s);
  assert.deepEqual(db.sql.prepare('SELECT id, source, status FROM stations ORDER BY id').all().map((r) => ({ ...r })), [
    { id: 'MOT-ALM-00114', source: 'nap', status: 'active' },
    { id: 'OSM-w1', source: 'osm', status: 'merged' },
    { id: 'OSM-w2', source: 'osm', status: 'missing_from_osm' },
  ]);
  // The codes are in the search index.
  assert.deepEqual(db.sql.prepare(`SELECT id FROM stations_fts WHERE stations_fts MATCH '"ALM-00155"' ORDER BY id`).all().map((r) => r.id), ['OSM-w1', 'OSM-w2']);
  // A second merge of the same pair changes nothing.
  for (const s of mergeStatements({ from: 'OSM-w1', to: 'MOT-ALM-00114' }, 't4')) db.sql.exec(s);
  assert.equal((db.sql.prepare('SELECT site_tag_old FROM photos WHERE id = ?').get('p1') as { site_tag_old: string }).site_tag_old, 'OSM-w1');
});

// Stations in service that only OSM has (the feed's `operating` array).
const operating = (id: string, extra: Partial<FeedPlanned> = {}): FeedPlanned =>
  planned(id, { lifecycle: 'operating', codes: [], name: 'Continente Peniche', operator: 'Continente', access: 'yes', ...extra });

test('operating rows keep their charge_points and access; construction ones never get an access', () => {
  const [a, b] = toConstructionRows([
    operating('OSM-w1', { osm: { element: 'way/1', stalls: ['node/2', 'node/2', 'bad', 'way/1', 'node/3'] }, access: 'customers' }),
    planned('OSM-w4', { access: 'yes' } as Partial<FeedPlanned>),
  ]);
  assert.equal(a.lifecycle, 'operating');
  assert.equal(a.osm_stalls, 'node/2 node/3');
  assert.equal(a.access, 'customers');
  assert.equal(b.access, null);
  assert.equal(toConstructionRows([operating('OSM-w5', { access: 'private' })])[0].access, null);
});

test('a NAP station matched to a charge_point merges the OSM station; two of them leave it to a moderator', () => {
  const [a, b] = toConstructionRows([
    operating('OSM-w1', { osm: { element: 'way/1', stalls: ['node/11', 'node/12'] } }),
    operating('OSM-w2', { osm: { element: 'way/2', stalls: ['node/21', 'node/22'] } }),
  ]);
  const nap = [napAt('CNT-1', 'node/12', 'X'), napAt('CNT-2', 'node/21', 'Y'), napAt('CNT-3', 'node/22', 'Z')];
  const d = diffConstruction([a, b], [current(a), current(b)], nap);
  assert.deepEqual(d.merges, [{ from: 'OSM-w1', to: 'CNT-1' }]);
  // Not new: an active NAP station on a charge_point means it is open in the NAP already.
  assert.deepEqual(diffConstruction([a, b], [], nap).upsert, []);
  assert.equal(autoMerge({ osm_ref: 'way/1', codes: null, osm_stalls: 'node/11 node/12' }, { osm_ref: 'node/11', code: 'X' }), true);
});

test('a station in service on OSM that left the NAP gets no second page: the NAP station is flagged', () => {
  const [byElement, byCode, other] = toConstructionRows([
    operating('OSM-n1', { osm: { element: 'node/1' } }),
    operating('OSM-n2', { codes: ['PTL-00007'] }),
    operating('OSM-n3'),
  ]);
  const nap = [napAt('HRZ-1', 'node/1', 'AAA-00001', 'missing_from_nap'), napAt('HRZ-PTL-00007', null, 'PTL-00007', 'missing_from_nap'),
    { ...napAt('OLD-1', 'node/9', 'BBB-00001', 'missing_from_nap'), lifecycle: 'operating' },
    { ...napAt('BACK-1', 'node/8', 'CCC-00001'), lifecycle: 'operating' }];
  const d = diffConstruction([byElement, byCode, other], [], nap);
  assert.deepEqual(d.upsert.map((r) => r.id), ['OSM-n3']);
  assert.deepEqual(d.same, [{ from: 'OSM-n1', to: 'HRZ-1' }, { from: 'OSM-n2', to: 'HRZ-PTL-00007' }]);
  assert.deepEqual(d.napInService, ['HRZ-1', 'HRZ-PTL-00007']);
  // No longer listed by OSM, or back in the NAP: the flag goes.
  assert.deepEqual(d.napCleared, ['BACK-1', 'OLD-1']);
  // Already flagged: nothing to write again.
  assert.deepEqual(diffConstruction([byElement], [], [{ ...nap[0], lifecycle: 'operating' }]).napInService, []);
  // A feed without `operating` leaves the flags alone.
  const old = diffConstruction([], [], nap, new Set(['construction']));
  assert.equal(old.napInService, undefined);
  assert.equal(old.napCleared, undefined);
});

test('a feed without the operating array keeps the stations in service; a site that opened keeps its id', () => {
  const [built] = toConstructionRows([planned('OSM-w1')]);
  const [open] = toConstructionRows([operating('OSM-w2')]);
  const cur = [current(built), current(open)];
  assert.deepEqual(diffConstruction([built], cur, [], new Set(['construction'])).missing, []);
  assert.deepEqual(diffConstruction([built], cur, []).missing, ['OSM-w2']);
  // Under construction yesterday, in service today: updated, never missing.
  const [opened] = toConstructionRows([operating('OSM-w1')]);
  const d = diffConstruction([opened, open], cur, []);
  assert.deepEqual(d.upsert.map((r) => [r.id, r.lifecycle]), [['OSM-w1', 'operating']]);
  assert.deepEqual(d.missing, []);
});

test('constructionSql: lifecycle, charge_points and the NAP flag on the real schema', () => {
  const db = d1();
  db.sql.exec(`INSERT INTO stations (id, code, name, lat, lon, osm_ref, status, updated_at) VALUES
    ('HRZ-PTL-00007', 'PTL-00007', 'Ponte de Lima', 41.77, -8.59, NULL, 'missing_from_nap', 'x'),
    ('EDP-1', 'AAA-00001', 'Back', 41.0, -8.0, NULL, 'active', 'x');
    UPDATE stations SET lifecycle = 'operating' WHERE id = 'EDP-1';`);
  const [a] = toConstructionRows([operating('OSM-w1', { osm: { element: 'way/1', stalls: ['node/2'] }, access: 'customers' })]);
  for (const s of constructionSql({ upsert: [a], missing: [], merges: [], napInService: ['HRZ-PTL-00007'], napCleared: ['EDP-1'] }, 't1')) db.sql.exec(s);
  assert.deepEqual(db.sql.prepare('SELECT id, source, status, lifecycle, osm_stalls, access FROM stations ORDER BY id').all().map((r) => ({ ...r })), [
    { id: 'EDP-1', source: 'nap', status: 'active', lifecycle: null, osm_stalls: null, access: null },
    { id: 'HRZ-PTL-00007', source: 'nap', status: 'missing_from_nap', lifecycle: 'operating', osm_stalls: null, access: null },
    { id: 'OSM-w1', source: 'osm', status: 'active', lifecycle: 'operating', osm_stalls: 'node/2', access: 'customers' },
  ]);
  // Enum validation lives in TypeScript (0039 removed enum CHECKs on stations
  // so adding future sources/statuses never forces another table rebuild).
  assert.deepEqual(toConstructionRows([operating('OSM-w2', { lifecycle: 'planned' })]), []);
  assert.equal(toConstructionRows([operating('OSM-w2', { access: 'private' })])[0].access, null);
});

test('several NAP stations on the charge_points: no automatic merge, even when a code singles one out', () => {
  const [a] = toConstructionRows([operating('OSM-w1', { codes: ['CNT-00001'], osm: { element: 'way/1', stalls: ['node/11', 'node/12'] } })]);
  const nap = [napAt('CNT-1', 'node/11', 'CNT-00001'), napAt('CNT-2', 'node/12', 'CNT-00002')];
  assert.deepEqual(diffConstruction([a], [current(a)], nap).merges, []);
});

test('the merge reads the feed over what D1 stored: a charge_point OSM dropped does not merge', () => {
  const [stored] = toConstructionRows([operating('OSM-w1', { osm: { element: 'way/1', stalls: ['node/12'] } })]);
  const [now] = toConstructionRows([operating('OSM-w1', { osm: { element: 'way/1', stalls: [] } })]);
  const nap = [napAt('CNT-1', 'node/12', 'X')];
  assert.deepEqual(diffConstruction([now], [current(stored)], nap).merges, []);
  // Gone from the feed: what D1 stored is all there is.
  assert.deepEqual(diffConstruction([], [current(stored)], nap).merges, [{ from: 'OSM-w1', to: 'CNT-1' }]);
});

test('a stored station that opens as a NAP station gone from the NAP merges into it', () => {
  const [built] = toConstructionRows([planned('OSM-n1', { codes: ['PTL-00007'] })]);
  const [opened] = toConstructionRows([operating('OSM-n1', { codes: ['PTL-00007'] })]);
  const d = diffConstruction([opened], [current(built)], [napAt('HRZ-PTL-00007', null, 'PTL-00007', 'missing_from_nap')]);
  assert.deepEqual(d.merges, [{ from: 'OSM-n1', to: 'HRZ-PTL-00007' }]);
  assert.deepEqual(d.upsert, []);
  assert.deepEqual(d.missing, []);
  assert.deepEqual(d.napInService, ['HRZ-PTL-00007']);
});

test('the guard refuses to clear over half of ten or more in-service flags', () => {
  const nap = Array.from({ length: 10 }, (_, i) => ({ ...napAt(`X-${i}`, null, null, 'missing_from_nap'), lifecycle: 'operating' }));
  const d = diffConstruction([], [], nap);
  assert.equal(d.napCleared?.length, 10);
  assert.match(checkConstructionMissing(d, [], 10) ?? '', /refusing: 10 of 10 NAP stations/);
  assert.equal(checkConstructionMissing(d, [], 30), null);
});

test('gone from the NAP: several candidates never merge, and a code mismatch is no match', () => {
  const [built] = toConstructionRows([planned('OSM-w1', { codes: [] })]);
  const [opened] = toConstructionRows([operating('OSM-w1', { osm: { element: 'way/1', stalls: ['node/11', 'node/12'] } })]);
  const two = [napAt('A-1', 'node/11', 'AAA-00001', 'missing_from_nap'), napAt('B-1', 'node/12', 'BBB-00001', 'missing_from_nap')];
  const d = diffConstruction([opened], [current(built)], two);
  assert.deepEqual(d.merges, []);
  assert.deepEqual(d.upsert.map((r) => r.id), ['OSM-w1']);
  assert.deepEqual(d.napInService, ['A-1', 'B-1']);
  // A new one is still not created: it is one of them.
  const fresh = diffConstruction([opened], [], two);
  assert.deepEqual(fresh.upsert, []);
  assert.equal(fresh.same, undefined);
  // Same element, but OSM names another code: not that station.
  const [coded] = toConstructionRows([operating('OSM-n5', { codes: ['CCC-00009'] })]);
  const other = diffConstruction([coded], [], [napAt('C-1', 'node/5', 'CCC-00001', 'missing_from_nap')]);
  assert.deepEqual(other.upsert.map((r) => r.id), ['OSM-n5']);
  assert.deepEqual(other.napInService, []);
});
