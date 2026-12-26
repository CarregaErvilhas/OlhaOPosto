// Places to confirm on site (Docs/arquitetura.md, *Postos por confirmar*): the
// `toConfirm` array of the feed, from the import to the page, the API and the
// moderators' merge.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  checkConstructionMissing, checkToConfirm, constructionSql, diffConstruction, holdToConfirm, toConstructionRows,
  type ConstructionRow, type CurrentRow, type FeedPlanned, type Lifecycle,
} from '../scripts/lib/construction.ts';
import { validateFeed } from '../scripts/lib/stations.ts';
import { missingStationsWithPhotos, rekey } from '../src/aliases.ts';
import { tokenHash } from '../src/auth.ts';
import { submitComment } from '../src/comments.ts';
import { searchSites } from '../public/mapsites.js';
import worker from '../src/index.ts';
import { buildSites } from '../src/sites.ts';
import { LEADS } from '../src/types.ts';
import { d1 } from './d1.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const LEAD = 'CNF-7cc6e8869e';
const lead = (id: string, extra: Partial<FeedPlanned> = {}): FeedPlanned => ({
  id, lifecycle: 'unconfirmed', codes: [], name: null, operator: null, city: 'Aveiro', region: 'CONT',
  lat: 40.65, lon: -8.61, notes: ['Possível novo posto'], ...extra,
});
const osm = (id: string, extra: Partial<FeedPlanned> = {}): FeedPlanned =>
  lead(id, { osm: { element: `node/${id.slice(5)}` }, notes: ['Verificar se ainda existe'], ...extra });
const current = (r: ConstructionRow, status = 'active'): CurrentRow => ({ ...r, status });
const only = (...l: Lifecycle[]) => new Set(l);
const hex = (n: number) => `CNF-${n.toString(16).padStart(10, '0')}`;

const D1_COLUMNS = `id, source, status, code, codes, operator, name, address, municipality, region, lat, lon, osm_ref, lifecycle, osm_stalls, access, notes, near_osm`;
// What scripts/import-stations.ts does with these arrays, on the test D1.
function importInto(db: ReturnType<typeof d1>, feed: { planned?: FeedPlanned[]; operating?: FeedPlanned[]; toConfirm?: FeedPlanned[] }, at = 'x') {
  const present = only(...(feed.planned ? ['construction' as const] : []), ...(feed.operating ? ['operating' as const] : []),
    ...(feed.toConfirm ? ['unconfirmed' as const] : []));
  const all = db.sql.prepare(`SELECT ${D1_COLUMNS} FROM stations`).all() as unknown as CurrentRow[];
  const d = diffConstruction(
    present.size ? toConstructionRows([...(feed.planned ?? []), ...(feed.operating ?? []), ...(feed.toConfirm ?? [])]) : null,
    all.filter((s) => s.source === 'osm' || s.source === 'lead'), all.filter((s) => s.source === 'nap'), present,
    new Map(db.sql.prepare('SELECT old_id, new_id FROM station_aliases').all().map((a) => [String(a.old_id), String(a.new_id)])),
  );
  db.sql.exec(constructionSql(d, at).join('\n'));
  return d;
}
const state = (db: ReturnType<typeof d1>, id: string) =>
  ({ ...db.sql.prepare('SELECT source, status, lifecycle, notes, near_osm FROM stations WHERE id = ?').get(id) });

test('rows: leads and OSM elements, notes cleaned and capped, odd ids out', () => {
  const rows = toConstructionRows([
    lead(LEAD, { notes: [' Duas\nlinhas\u0007 ', '', 'x'.repeat(600), 'Duas linhas', 3 as never], near: 'way/1578915637' }),
    osm('OSM-n1', { near: 'javascript:1' }),
    lead('CNF-XYZ'), lead('CNF-00011'), lead('MAN-AAAAAAAAAA'), lead(LEAD),
    lead(hex(2), { lifecycle: 'operating' }), lead(hex(3), { lat: NaN }),
    osm('OSM-n2', { osm: { element: 'node/3' } }),
  ]);
  assert.deepEqual(rows.map((r) => [r.id, r.source, r.osm_ref, r.near_osm]), [
    [LEAD, 'lead', null, 'way/1578915637'], ['OSM-n1', 'osm', 'node/1', null],
  ]);
  assert.equal(rows[0].notes, `Duas linhas\n${'x'.repeat(500)}`);
  // In two arrays at once: what OSM maps now wins over «to confirm».
  const twice = toConstructionRows([osm('OSM-n1', { lifecycle: 'operating', access: 'yes' }), osm('OSM-n1')]);
  assert.deepEqual(twice.map((r) => [r.lifecycle, r.notes]), [['operating', null]]);
  assert.throws(() => validateFeed({ schema: 2, generatedAt: 'x', sites: [], toConfirm: {} }), /toConfirm must be an array/);
});

test('import: in, unchanged, opened, off the list, back', () => {
  const db = d1();
  const list = [lead(LEAD, { near: 'way/5' }), osm('OSM-n1'), osm('OSM-n2')];
  importInto(db, { planned: [], operating: [], toConfirm: list });
  assert.deepEqual(state(db, LEAD), { source: 'lead', status: 'active', lifecycle: 'unconfirmed', notes: 'Possível novo posto', near_osm: 'way/5' });
  assert.equal(state(db, 'OSM-n1').source, 'osm');
  const same = importInto(db, { planned: [], operating: [], toConfirm: list });
  assert.deepEqual([same.upsert, same.missing, same.merges], [[], [], []]);
  // A new note writes that column only, so the search index stays as it is.
  const noted = diffConstruction(toConstructionRows([lead(LEAD, { near: 'way/5', notes: ['Outra'] })]),
    (db.sql.prepare(`SELECT ${D1_COLUMNS} FROM stations`).all() as unknown as CurrentRow[]), [], only());
  assert.deepEqual(constructionSql(noted, 'y'), [`UPDATE stations SET notes = 'Outra', status = 'active', updated_at = 'y' WHERE id = '${LEAD}' AND source = 'lead' AND status <> 'merged';`]);
  // A feed without the key says nothing about them; nor does one with it alone about the rest.
  assert.deepEqual(importInto(db, { planned: [], operating: [] }).missing, []);
  assert.deepEqual(importInto(db, {}).missing, []);
  // One is being built, the other opened: same page, no notes left.
  importInto(db, { planned: [osm('OSM-n1', { lifecycle: 'construction' })], operating: [osm('OSM-n2', { lifecycle: 'operating', access: 'yes' })], toConfirm: [lead(LEAD)] });
  assert.deepEqual(state(db, 'OSM-n1'), { source: 'osm', status: 'active', lifecycle: 'construction', notes: null, near_osm: null });
  assert.equal(state(db, 'OSM-n2').lifecycle, 'operating');
  // Off the list: the row stays, each with its own status.
  importInto(db, { planned: [], operating: [], toConfirm: [osm('OSM-n2')] });
  assert.equal(state(db, LEAD).status, 'missing_from_list');
  assert.equal(state(db, 'OSM-n1').status, 'missing_from_osm');
  assert.deepEqual([state(db, 'OSM-n2').status, state(db, 'OSM-n2').lifecycle], ['active', 'unconfirmed']);
  importInto(db, { planned: [], operating: [], toConfirm: list });
  assert.equal(state(db, LEAD).status, 'active');
});

test('merges: an OSM one as before, a lead never on its own, and one that is a NAP station redirects to it', () => {
  const db = d1();
  db.sql.exec(`INSERT INTO stations (id, code, lat, lon, osm_ref, status, updated_at) VALUES
    ('EDP-TND-00002', 'TND-00002', 40.65, -8.61, 'node/9', 'missing_from_nap', 'x')`);
  const gone = importInto(db, { toConfirm: [osm('OSM-n9', { codes: ['TND-00002'] }), osm('OSM-n1'), lead(LEAD, { codes: ['TND-00002'] })] });
  assert.deepEqual(gone.merges, [{ from: 'OSM-n9', to: 'EDP-TND-00002' }]);
  // Every id of the list answers: that one with a redirect.
  assert.deepEqual(['OSM-n9', 'OSM-n1', LEAD].map((id) => state(db, id).status), ['merged', 'active', 'active']);
  const alias = (id: string) => db.sql.prepare('SELECT new_id FROM station_aliases WHERE old_id = ?').get(id)?.new_id;
  assert.equal(alias('OSM-n9'), 'EDP-TND-00002');
  // The same list again: nothing to do.
  const again = importInto(db, { toConfirm: [osm('OSM-n9', { codes: ['TND-00002'] }), osm('OSM-n1'), lead(LEAD, { codes: ['TND-00002'] })] });
  assert.deepEqual([again.upsert, again.merges, again.missing], [[], [], []]);
  // Into a NAP station a moderator re-keyed: one hop, to the new one.
  db.sql.exec(`INSERT INTO stations (id, code, lat, lon, status, updated_at) VALUES
    ('EDP-TND-00003', 'TND-00003', 40.65, -8.61, 'missing_from_nap', 'x'), ('EDP-TND-00004', 'TND-00004', 40.65, -8.61, 'active', 'x');
    INSERT INTO station_aliases (old_id, new_id, created_at) VALUES ('EDP-TND-00003', 'EDP-TND-00004', 'x')`);
  importInto(db, { toConfirm: [osm('OSM-n8', { codes: ['TND-00003'] }), osm('OSM-n1'), lead(LEAD, { codes: ['TND-00002'] })] });
  assert.equal(alias('OSM-n8'), 'EDP-TND-00004');
  // It says nothing about the NAP station being in service.
  assert.equal(db.sql.prepare(`SELECT lifecycle FROM stations WHERE id = 'EDP-TND-00002'`).get()!.lifecycle, null);
  // The NAP publishes both, at the very same place and with the same code.
  db.sql.exec(`INSERT INTO stations (id, code, lat, lon, osm_ref, updated_at) VALUES ('EDP-AVR-00001', 'AVR-00001', 40.65, -8.61, 'node/1', 'x');
    UPDATE stations SET status = 'active' WHERE id = 'EDP-TND-00002'`);
  assert.deepEqual(importInto(db, { toConfirm: [osm('OSM-n1'), lead(LEAD, { codes: ['TND-00002'] })] }).merges, [{ from: 'OSM-n1', to: 'EDP-AVR-00001' }]);
  // New and already an active one's: the same, in one run.
  db.sql.exec(`INSERT INTO stations (id, code, lat, lon, osm_ref, updated_at) VALUES ('EDP-AVR-00002', 'AVR-00002', 40.65, -8.61, 'node/7', 'x')`);
  importInto(db, { toConfirm: [osm('OSM-n7'), lead(LEAD, { codes: ['TND-00002'] })] });
  assert.equal(alias('OSM-n7'), 'EDP-AVR-00002');
  assert.equal(state(db, LEAD).status, 'active');
});

test('a station gone from the NAP never wins over several active ones', () => {
  const db = d1();
  db.sql.exec(`INSERT INTO stations (id, code, lat, lon, osm_ref, status, updated_at) VALUES
    ('EDP-TND-00002', 'TND-00002', 40.65, -8.61, NULL, 'missing_from_nap', 'x'),
    ('EDP-TND-00007', 'TND-00007', 40.65, -8.61, 'node/9', 'active', 'x'), ('EDP-TND-00008', 'TND-00008', 40.65, -8.61, 'node/9', 'active', 'x')`);
  assert.deepEqual(importInto(db, { toConfirm: [osm('OSM-n9', { codes: ['TND-00002'] })] }).merges, []);
  assert.equal(state(db, 'OSM-n9').status, 'active');
  // Nor in a later run, once it is stored.
  assert.deepEqual(importInto(db, { toConfirm: [osm('OSM-n9', { codes: ['TND-00002'] })] }).merges, []);
  assert.equal(state(db, 'OSM-n9').status, 'active');
});

test('a merge into a station that was re-keyed moves its content where the redirect goes', () => {
  const db = d1();
  db.sql.exec(`INSERT INTO stations (id, code, lat, lon, osm_ref, status, updated_at) VALUES
    ('EDP-TND-00002', 'TND-00002', 40.65, -8.61, NULL, 'missing_from_nap', 'x'), ('EDP-TND-00005', 'TND-00005', 40.65, -8.61, NULL, 'active', 'x');
    INSERT INTO station_aliases (old_id, new_id, created_at) VALUES ('EDP-TND-00002', 'EDP-TND-00005', 'x');
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('u', 1, 'U', 'trusted', 'x', 'x');`);
  importInto(db, { toConfirm: [osm('OSM-n9')] });
  db.sql.exec(`INSERT INTO comments (id, station_id, user_id, body, status, created_at) VALUES ('c', 'OSM-n9', 'u', 'x', 'published', 'x')`);
  importInto(db, { toConfirm: [osm('OSM-n9', { codes: ['TND-00002'] })] });
  const row = (q: string) => ({ ...db.sql.prepare(q).get() });
  assert.deepEqual([row(`SELECT new_id FROM station_aliases WHERE old_id = 'OSM-n9'`), row(`SELECT station_id FROM comments`)],
    [{ new_id: 'EDP-TND-00005' }, { station_id: 'EDP-TND-00005' }]);
});

test('notes long enough split the insert below the size D1 takes', () => {
  const note = (i: number, k: number) => `${i}-${k} ${'é'.repeat(480)}`;
  const rows = toConstructionRows(Array.from({ length: 100 }, (_, i) => lead(hex(i), { notes: [0, 1, 2, 3, 4].map((k) => note(i, k)) })));
  const sql = constructionSql({ upsert: rows, merges: [], missing: [] }, 'x');
  assert.ok(sql.length > 1);
  for (const s of sql) assert.ok(new TextEncoder().encode(s).length < 100_000);
  const db = d1();
  db.sql.exec(sql.join('\n'));
  assert.equal(db.sql.prepare(`SELECT COUNT(*) AS n FROM stations`).get()!.n, 100);
});

test('the brake counts the ones to confirm on their own', () => {
  const leads = toConstructionRows(Array.from({ length: 12 }, (_, i) => lead(hex(i)))).map((r) => current(r));
  const others = toConstructionRows(Array.from({ length: 40 }, (_, i) => osm(`OSM-n${i + 1}`, { lifecycle: 'operating' }))).map((r) => current(r));
  const all = [...leads, ...others];
  const cut = (missing: CurrentRow[]) => {
    const d = { upsert: [], merges: [], missing: missing.map((c) => c.id) };
    return [checkToConfirm(d, all), checkConstructionMissing(d, all)];
  };
  // Only that list is held: the stations are imported all the same.
  const [held, refused] = cut(leads.slice(0, 7));
  assert.match(held ?? '', /^7 of 12 stations to confirm/);
  assert.equal(refused, null);
  assert.match(cut(others.slice(0, 21))[1] ?? '', /21 of 40 stations from OSM/);
  assert.deepEqual(cut([...leads.slice(0, 6), ...others.slice(0, 20)]), [null, null]);
});

test('a held list stays as it is, and the rest goes on', () => {
  const nap = [{ id: 'EDP-TND-00005', status: 'active', code: 'TND-00005', osm_ref: 'node/77' }];
  const cur = toConstructionRows([
    ...Array.from({ length: 12 }, (_, i) => lead(hex(i))), osm('OSM-n1'), osm('OSM-n2', { lifecycle: 'operating' }),
  ]).map((r) => current(r));
  // Every lead under a new id, one site that opened, one gone, two new ones, one of them the NAP's.
  const rows = toConstructionRows([
    ...Array.from({ length: 12 }, (_, i) => lead(hex(100 + i))), osm('OSM-n1', { lifecycle: 'operating' }),
    osm('OSM-n3', { lifecycle: 'construction' }), osm('OSM-n77'),
  ]);
  const d = diffConstruction(rows, cur, nap);
  assert.deepEqual([d.missing.length, d.merges], [13, [{ from: 'OSM-n77', to: 'EDP-TND-00005' }]]);
  assert.ok(checkToConfirm(d, cur));
  const h = holdToConfirm(d, cur, rows);
  assert.deepEqual([h.upsert.map((r) => r.id), h.missing, h.merges], [['OSM-n1', 'OSM-n3'], ['OSM-n2'], []]);
  assert.equal(checkToConfirm(h, cur), null);
});

test('a held list brings no old one back, changes none and merges none for being off it', () => {
  const db = d1();
  const old = [...Array.from({ length: 12 }, (_, i) => lead(hex(i))), osm('OSM-n1'), osm('OSM-n2')];
  importInto(db, { operating: [], toConfirm: [...old, lead(LEAD)] });
  importInto(db, { operating: [], toConfirm: old });
  assert.equal(state(db, LEAD).status, 'missing_from_list');
  const cur = db.sql.prepare(`SELECT ${D1_COLUMNS} FROM stations`).all() as unknown as CurrentRow[];
  // LEAD is back, OSM-n1 has other notes, and OSM-n2 is off the list and a charge_point of OSM-w9.
  const rows = toConstructionRows([
    osm('OSM-w9', { lifecycle: 'operating', osm: { element: 'way/9', stalls: ['node/2'] } }), lead(LEAD), osm('OSM-n1', { notes: ['Outra'] }),
  ]);
  const d = diffConstruction(rows, cur, []);
  assert.deepEqual([d.upsert.map((r) => r.id), d.merges], [['OSM-w9', LEAD, 'OSM-n1'], [{ from: 'OSM-n2', to: 'OSM-w9' }]]);
  const h = holdToConfirm(d, cur, rows);
  assert.deepEqual([h.upsert.map((r) => r.id), h.missing, h.merges], [['OSM-w9'], [], []]);
});

async function world() {
  const db = d1();
  db.sql.exec(`
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('mod', 1, 'Mo', 'moderator', 'x', 'x'), ('tru', 2, 'Tru', 'trusted', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('${await tokenHash('m')}', 'mod', 'x', '2999-01-01'), ('${await tokenHash('t')}', 'tru', 'x', '2999-01-01')`);
  importInto(db, { planned: [], operating: [], toConfirm: [
    lead(LEAD, { name: 'Hotel', notes: ['Confirmar <script>alert(1)</script> & "potência"'] }), osm('OSM-n1', { name: 'TND-00002', codes: ['TND-00002'], city: 'Tondela', lat: 40.51, lon: -8.08 }),
  ] });
  const env = { DB: db } as never;
  const get = async (path: string) => worker.fetch(new Request(SITE + path), env, { waitUntil() {} } as never);
  const req = (path: string, who: string, fields: Record<string, string>) => new Request(SITE + path, {
    method: 'POST', headers: { origin: SITE, cookie: `__Host-oop_session=${who}` }, body: new URLSearchParams({ lang: 'pt', ...fields }),
  });
  const merge = async (old: string, nw: string) =>
    (await rekey(req('/admin/rekey', 'm', { old, new: nw }), env, new Date(), async () => new Response('{}'))).headers.get('location') ?? '';
  return { db, env, get, req, merge };
}

test('page: says there may be nothing there, shows the notes escaped with the credit, and stays out of search engines', async () => {
  const w = await world();
  const pt = await (await w.get(`/postos/${LEAD}`)).text();
  assert.match(pt, /Por confirmar: pode não haver aqui nenhum posto/);
  assert.match(pt, /<span class="chip warn">Por confirmar<\/span>/);
  assert.doesNotMatch(pt, /Em construção/);
  assert.ok(pt.includes('Confirmar &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;potência&quot;'));
  assert.ok(!pt.includes('<script>alert(1)'));
  assert.ok(pt.includes(`href="${LEADS.url}"`) && pt.includes('Alexandre Moleiro'));
  assert.match(pt, /<meta name="robots" content="noindex">/);
  // Everything a station takes.
  assert.ok(pt.includes(`/enviar?posto=${LEAD}`) && /id="comentarios"/.test(pt) && /id="avaliacoes"/.test(pt));
  const en = await (await w.get(`/en/stations/OSM-n1`)).text();
  assert.match(en, /To confirm: there may be no charger here/);
  assert.match(en, /<li><span lang="pt-PT">Verificar se ainda existe<\/span><\/li>/);
  assert.match(en, /Source: OpenStreetMap/);
  assert.doesNotMatch(en, /Moleiro/);
  // Off the list: the page stays, with its own words.
  w.db.sql.exec(`UPDATE stations SET status = 'missing_from_list' WHERE id = '${LEAD}'`);
  assert.match(await (await w.get(`/postos/${LEAD}`)).text(), /saiu da lista dos postos por confirmar/);
  const xml = await (await w.get('/sitemap.xml')).text();
  assert.ok(!xml.includes(LEAD) && !xml.includes('OSM-n1'));
  // Opened: a station like any other.
  w.db.sql.exec(`UPDATE stations SET lifecycle = 'operating', notes = NULL WHERE id = 'OSM-n1'`);
  assert.doesNotMatch(await (await w.get('/postos/OSM-n1')).text(), /noindex/);
  assert.ok((await (await w.get('/sitemap.xml')).text()).includes('OSM-n1'));
});

test('API, search and map: marked as to confirm, and not counted as a site to cover', async () => {
  const w = await world();
  const one = await (await w.get(`/api/v1/stations/${LEAD}`)).json() as Record<string, unknown>;
  assert.deepEqual([one.lifecycle, one.source, one.status, one.osm, one.notes, one.sourceCredit],
    ['unconfirmed', 'lead', 'active', null, ['Confirmar <script>alert(1)</script> & "potência"'], { ...LEADS }]);
  const other = await (await w.get('/api/v1/stations/OSM-n1')).json() as Record<string, unknown>;
  assert.deepEqual([other.lifecycle, other.source, other.sourceCredit, other.codes], ['unconfirmed', 'osm', null, ['TND-00002']]);
  const found = await (await w.get('/api/v1/stations?q=aveiro')).json() as { results: Record<string, unknown>[] };
  assert.deepEqual(found.results.map((r) => [r.id, r.lifecycle]), [[LEAD, 'unconfirmed']]);
  assert.match(await (await w.get('/pesquisa?q=aveiro')).text(), /Por confirmar/);
  w.db.sql.exec(`INSERT INTO stations (id, lat, lon, updated_at) VALUES ('EZC-AMD-00001', 38.7, -9.2, 'x')`);
  const built = await buildSites(w.env);
  assert.deepEqual((JSON.parse(built.body) as { sites: unknown[][] }).sites.map((s) => [s[0], s.length, s[6]]),
    [[LEAD, 7, 'unconfirmed'], ['EZC-AMD-00001', 6, undefined], ['OSM-n1', 7, 'unconfirmed']]);
  assert.equal(built.stats.totalSites, 1);
  // The search without the API says it too.
  const sites = (JSON.parse(built.body) as { sites: never[] }).sites;
  assert.deepEqual(searchSites(sites, LEAD).map((r: { lifecycle?: string }) => r.lifecycle), ['unconfirmed']);
  assert.deepEqual(searchSites(sites, 'amd 00001').map((r: { lifecycle?: string }) => r.lifecycle), [undefined]);
});

test('a lead takes a comment, is suggested to moderators, and merges by hand with all it has', async () => {
  const w = await world();
  const ids = async () => (await missingStationsWithPhotos({ DB: w.db } as never)).map((r) => [r.id, r.suggest, r.comment_count]);
  const said = await submitComment(w.req('/comentarios', 't', { posto: LEAD, texto: 'Já lá está um posto' }), w.env);
  assert.match(said.headers.get('location') ?? '', /comentario=ok/);
  // Nothing beside it yet. Another place to confirm is no answer.
  importInto(w.db, { toConfirm: [lead(LEAD), lead(hex(7)), osm('OSM-n1'), osm('OSM-n3')] });
  assert.deepEqual(await ids(), []);
  // A station a few metres away: only the lead someone wrote about is listed.
  importInto(w.db, { planned: [osm('OSM-n5', { lifecycle: 'construction', lat: 40.6502 })] });
  assert.deepEqual(await ids(), [[LEAD, 'OSM-n5', 1]]);
  // The works the feed says are beside it come before whatever is nearer, with nothing on it.
  importInto(w.db, { planned: [osm('OSM-n5', { lifecycle: 'construction', lat: 40.6502 }), osm('OSM-n6', { lifecycle: 'construction', lat: 40.6504 })],
    toConfirm: [lead(LEAD), lead(hex(7), { near: 'node/6' }), osm('OSM-n1'), osm('OSM-n3')] });
  assert.deepEqual(await ids(), [[hex(7), 'OSM-n6', 0], [LEAD, 'OSM-n5', 1]]);
  const page = await (await worker.fetch(new Request(`${SITE}/admin/fila?tipo=postos`, { headers: { cookie: '__Host-oop_session=m' } }), w.env, {} as never)).text();
  assert.match(page, /Por confirmar<\/span>/);
  assert.match(page, /Juntar ao posto</);

  w.db.sql.exec(`INSERT INTO stations (id, source, lat, lon, status, reviewed_at, updated_at) VALUES
    ('MAN-AAAAAAAAAA', 'manual', 40.65, -8.61, 'active', NULL, 'x'), ('MAN-BBBBBBBBBB', 'manual', 40.65, -8.61, 'active', 'x', 'x');
    INSERT INTO stations (id, code, lat, lon, status, updated_at) VALUES ('OLD-1', 'OLD-1', 40.65, -8.61, 'missing_from_nap', 'x')`);
  // Never into another lead or a station still in the queue, nor anything into a lead.
  for (const to of [hex(7), 'MAN-AAAAAAAAAA']) assert.match(await w.merge(LEAD, to), /erro=missing/, to);
  for (const to of [LEAD, 'OSM-n1']) for (const from of ['OSM-n5', 'MAN-AAAAAAAAAA', 'OLD-1']) assert.match(await w.merge(from, to), /erro=missing/, `${from} ${to}`);
  assert.match(await w.merge(LEAD, 'OSM-n1'), /erro=missing/);
  // The import makes the new one a place to confirm between the check and the write.
  const prepare = w.db.prepare;
  w.db.prepare = ((q: string) => {
    if (q.startsWith('UPDATE comments SET')) w.db.sql.exec(`UPDATE stations SET lifecycle = 'unconfirmed' WHERE id = 'OSM-n5'`);
    return prepare(q);
  }) as typeof prepare;
  assert.match(await w.merge(LEAD, 'OSM-n5'), /erro=stale/);
  w.db.prepare = prepare;
  w.db.sql.exec(`UPDATE stations SET lifecycle = 'construction' WHERE id = 'OSM-n5'`);
  assert.equal(state(w.db, LEAD).status, 'active');
  assert.match(await w.merge(LEAD, 'OSM-n5'), /ok=merged/);
  assert.match(await w.merge(hex(7), 'MAN-BBBBBBBBBB'), /ok=merged/);
  assert.deepEqual(w.db.sql.prepare('SELECT station_id FROM comments').all().map((r) => r.station_id), ['OSM-n5']);
  assert.equal((await w.get(`/postos/${LEAD}`)).headers.get('location'), '/postos/OSM-n5');
  // Still on the feed's list: it does not come back.
  importInto(w.db, { toConfirm: [lead(LEAD, { name: 'Outro nome' }), lead(hex(7)), osm('OSM-n1'), osm('OSM-n3')] });
  assert.equal(state(w.db, LEAD).status, 'merged');
  // The works open and merge into the NAP station: the lead follows, in one hop.
  w.db.sql.exec(`INSERT INTO stations (id, code, lat, lon, osm_ref, updated_at) VALUES ('EDP-AVR-00001', 'AVR-00001', 40.65, -8.61, 'node/5', 'x')`);
  importInto(w.db, { planned: [osm('OSM-n5', { lifecycle: 'construction', lat: 40.6502 })] });
  assert.equal((await w.get(`/postos/${LEAD}`)).headers.get('location'), '/postos/EDP-AVR-00001');
});

test("a location's code in the merge form shows its stations to choose from", async () => {
  const w = await world();
  w.db.sql.exec(`INSERT INTO locations (id, level, name, lat, lon, updated_at) VALUES ('EST-w5', 'estacao', 'Loja', 40.65, -8.61, 'x'), ('EST-w6', 'estacao', 'Vazio', 40.65, -8.61, 'x');
    INSERT INTO stations (id, name, source, lat, lon, status, reviewed_at, area_id, location_id, updated_at) VALUES
      ('CNT-DC', 'Loja <b>', 'nap', 40.65, -8.61, 'active', NULL, 'EST-w5', 'EST-w5', 'x'),
      ('CNT-AC', 'Loja', 'nap', 40.65, -8.61, 'active', NULL, 'EST-w5', 'EST-w5', 'x'),
      ('MAN-AAAAAAAAAA', 'Loja', 'manual', 40.65, -8.61, 'active', NULL, 'EST-w5', 'EST-w5', 'x');
    INSERT INTO evses (station_id, point_id, max_kw, dc, updated_at) VALUES
      ('CNT-DC', '1', 50, 1, 'x'), ('CNT-DC', '2', 50, 1, 'x'), ('CNT-AC', '1', 22, 0, 'x')`);
  const post = async (fields: Record<string, string>, v = 'postos') =>
    (await worker.fetch(w.req(`/admin/rekey?v=${v}`, 'm', fields), w.env, { waitUntil() {} } as never)).headers.get('location') ?? '';
  const view = async (path: string) =>
    (await worker.fetch(new Request(SITE + path, { headers: { cookie: '__Host-oop_session=m' } }), w.env, { waitUntil() {} } as never)).text();
  const notice = (html: string) => /<div class="notice merge-choice"[\s\S]*?<\/div>/.exec(html)?.[0] ?? '';

  // Typed in any case. Nothing merges.
  const to = await post({ old: LEAD, new: ' est-W5 ' });
  assert.match(to, /^\/admin\/fila\?tipo=postos&/);
  assert.equal(state(w.db, LEAD).status, 'active');
  const box = notice(await view(to));
  assert.match(box, /EST-w5<\/a> é um local, não um posto/);
  assert.match(box, /2 tomadas · até 50 kW · DC/);
  assert.match(box, /1 tomada · até 22 kW · AC/);
  assert.ok(box.includes('Loja &lt;b&gt;') && !box.includes('<b>'));
  // Only what the merge would accept: not a manual station still waiting.
  assert.deepEqual([...box.matchAll(/name="new" value="([^"]+)"/g)].map((m) => m[1]), ['CNT-AC', 'CNT-DC']);
  assert.ok(box.includes('action="/admin/rekey?v=postos"') && !box.includes('name="back"'));

  // The manual-stations form gets its own answer back.
  const manual = notice(await view(await post({ old: 'MAN-AAAAAAAAAA', new: 'EST-w5', back: 'manual' }, 'tudo')));
  assert.ok(manual.includes('name="back" value="manual"') && manual.includes('action="/admin/rekey?v=tudo"'));
  assert.deepEqual([...manual.matchAll(/name="new" value="([^"]+)"/g)].map((m) => m[1]), ['CNT-AC', 'CNT-DC']);

  // A location with nothing to offer, or that does not exist.
  for (const id of ['EST-w6', 'HUB-w404']) assert.match(await view(await post({ old: LEAD, new: id })), new RegExp(`${id}</a> é um local, não um posto, e não tem`));
  // An address made by hand.
  assert.equal(notice(await view('/admin/fila?erro=local&juntar=NOPE&local=EST-w5')), '');

  // Already has an alias: no choice that the merge would then refuse.
  w.db.sql.exec(`INSERT INTO stations (id, lat, lon, status, updated_at) VALUES ('OLD-1', 40.65, -8.61, 'missing_from_nap', 'x');
    INSERT INTO station_aliases (old_id, new_id, created_at) VALUES ('OLD-1', 'CNT-AC', 'x')`);
  assert.match(await post({ old: 'OLD-1', new: 'EST-w5' }), /erro=stale/);
  assert.equal(notice(await view('/admin/fila?erro=local&juntar=OLD-1&local=EST-w5')), '');

  // The button merges.
  assert.match(await post({ old: LEAD, new: 'CNT-DC' }), /ok=merged/);
  assert.equal(state(w.db, LEAD).status, 'merged');
});

// One charge_point mapped alone, then its whole station mapped with another id.
test('a charge_point to confirm goes into the station that now has it, with its photos and comments', async () => {
  const whole = (id: string, stalls: string[], extra: Partial<FeedPlanned> = {}) =>
    osm(id, { lifecycle: 'operating', access: 'yes', osm: { element: `way/${id.slice(5)}`, stalls }, ...extra });
  const fill = async () => {
    const w = await world();
    importInto(w.db, { planned: [], operating: [], toConfirm: [osm('OSM-n1'), osm('OSM-n2')] });
    for (const [i, id] of ['OSM-n1', 'OSM-n2'].entries()) {
      await submitComment(w.req('/comentarios', 't', { posto: id, texto: id }), w.env);
      w.db.sql.exec(`INSERT INTO photos (id, station_id, uploader_id, panoramax_id, status, created_at) VALUES ('p${i}', '${id}', 'tru', 'x${i}', 'published', 'x')`);
    }
    return w;
  };
  const at = (w: Awaited<ReturnType<typeof world>>, table: string) =>
    w.db.sql.prepare(`SELECT station_id FROM ${table} ORDER BY station_id`).all().map((r) => r.station_id);
  const both = { planned: [], operating: [whole('OSM-w9', ['node/1', 'node/2'])], toConfirm: [] };

  // The station is new in the same feed that drops them.
  const w = await fill();
  importInto(w.db, both);
  assert.deepEqual([at(w, 'comments'), at(w, 'photos')], [['OSM-w9', 'OSM-w9'], ['OSM-w9', 'OSM-w9']]);
  assert.equal((await w.get('/postos/OSM-n1')).headers.get('location'), '/postos/OSM-w9');
  assert.equal(state(w.db, 'OSM-n1').status, 'merged');
  const again = importInto(w.db, both);
  assert.deepEqual([again.upsert, again.missing, again.merges], [[], [], []]);

  // Dropped one run before the station shows up: it still follows.
  const late = await fill();
  importInto(late.db, { planned: [], operating: [], toConfirm: [osm('OSM-n2')] });
  assert.equal(state(late.db, 'OSM-n1').status, 'missing_from_osm');
  importInto(late.db, { planned: [whole('OSM-w9', ['node/1'], { lifecycle: 'construction' })], operating: [], toConfirm: [osm('OSM-n2')] });
  assert.deepEqual(at(late, 'comments'), ['OSM-n2', 'OSM-w9']);

  // Still on the list, or its list not in this feed: nothing moves.
  const still = await fill();
  assert.deepEqual(importInto(still.db, { ...both, toConfirm: [osm('OSM-n1'), osm('OSM-n2')] }).merges, []);
  assert.deepEqual(importInto(still.db, { planned: [], operating: both.operating }).merges, []);

  // The station is already the NAP's: there at once, not through the OSM one.
  const nap = await fill();
  nap.db.sql.exec(`INSERT INTO stations (id, code, lat, lon, osm_ref, updated_at) VALUES ('EDP-AVR-00001', 'AVR-00001', 40.65, -8.61, 'way/9', 'x')`);
  importInto(nap.db, both);
  assert.deepEqual(at(nap, 'comments'), ['EDP-AVR-00001', 'EDP-AVR-00001']);
  assert.equal((await nap.get('/postos/OSM-n2')).headers.get('location'), '/postos/EDP-AVR-00001');

  // Two stations have it: a moderator decides, with only a comment to go by too.
  const two = await fill();
  two.db.sql.exec(`DELETE FROM photos`);
  importInto(two.db, { planned: [], operating: [whole('OSM-w8', ['node/1']), whole('OSM-w9', ['node/1'])], toConfirm: [osm('OSM-n2')] });
  assert.deepEqual((await missingStationsWithPhotos({ DB: two.db } as never)).map((r) => [r.id, r.status, r.comment_count]), [['OSM-n1', 'missing_from_osm', 1]]);
  assert.match(await two.merge('OSM-n1', 'OSM-w9'), /ok=merged/);
  assert.deepEqual(at(two, 'comments'), ['OSM-n2', 'OSM-w9']);

  // The station that has it now is itself to confirm: nothing merges into it.
  const unsure = await fill();
  importInto(unsure.db, { planned: [], operating: [], toConfirm: [osm('OSM-w9', { osm: { element: 'way/9', stalls: ['node/1'] } }), osm('OSM-n2')] });
  assert.equal(state(unsure.db, 'OSM-n1').status, 'missing_from_osm');

  // Merged by a moderator before: it follows to where that one went.
  const moved = await fill();
  importInto(moved.db, { planned: [], operating: [whole('OSM-w8', [])], toConfirm: [osm('OSM-n1'), osm('OSM-n2')] });
  moved.db.sql.exec(`INSERT INTO stations (id, source, lat, lon, osm_ref, lifecycle, status, updated_at) VALUES ('OSM-w9', 'osm', 40.65, -8.61, 'way/9', 'operating', 'merged', 'x');
    INSERT INTO station_aliases (old_id, new_id, created_at) VALUES ('OSM-w9', 'OSM-w8', 'x')`);
  importInto(moved.db, { planned: [], operating: [whole('OSM-w8', []), whole('OSM-w9', ['node/1'])], toConfirm: [osm('OSM-n2')] });
  assert.equal((await moved.get('/postos/OSM-n1')).headers.get('location'), '/postos/OSM-w8');
  assert.deepEqual(at(moved, 'comments'), ['OSM-n2', 'OSM-w8']);
  // That station is now to confirm itself: nothing moves.
  const unsureNow = await fill();
  importInto(unsureNow.db, { planned: [], operating: [whole('OSM-w8', [])], toConfirm: [osm('OSM-n1'), osm('OSM-n2')] });
  unsureNow.db.sql.exec(`INSERT INTO stations (id, source, lat, lon, osm_ref, lifecycle, status, updated_at) VALUES ('OSM-w9', 'osm', 40.65, -8.61, 'way/9', 'operating', 'merged', 'x');
    INSERT INTO station_aliases (old_id, new_id, created_at) VALUES ('OSM-w9', 'OSM-w8', 'x')`);
  const d = importInto(unsureNow.db, { planned: [], operating: [whole('OSM-w9', ['node/1'])], toConfirm: [osm('OSM-w8', { osm: { element: 'way/8' } }), osm('OSM-n2')] });
  assert.deepEqual(d.merges, []);
  assert.deepEqual(at(unsureNow, 'comments'), ['OSM-n1', 'OSM-n2']);

  // A moderator merged its station into it: never into itself, and it keeps its ratings.
  const back = await fill();
  back.db.sql.exec(`INSERT INTO stations (id, source, lat, lon, osm_ref, lifecycle, status, updated_at) VALUES ('OSM-w9', 'osm', 40.65, -8.61, 'way/9', 'operating', 'merged', 'x');
    INSERT INTO station_aliases (old_id, new_id, created_at) VALUES ('OSM-w9', 'OSM-n1', 'x');
    INSERT INTO station_ratings (station_id, user_id, stars, updated_at) VALUES ('OSM-n1', 'tru', 5, 'x')`);
  assert.deepEqual(importInto(back.db, { planned: [], operating: [whole('OSM-w9', ['node/1'])], toConfirm: [osm('OSM-n2')] }).merges, []);
  assert.equal(state(back.db, 'OSM-n1').status, 'missing_from_osm');
  assert.equal(back.db.sql.prepare(`SELECT COUNT(*) AS n FROM station_ratings WHERE station_id = 'OSM-n1'`).get()!.n, 1);
});

test('a merge a moderator made after the import read D1 keeps its redirect', () => {
  const db = d1();
  importInto(db, { planned: [], operating: [osm('OSM-w8', { lifecycle: 'operating', osm: { element: 'way/8' } }), osm('OSM-w7', { lifecycle: 'operating', osm: { element: 'way/7' } })], toConfirm: [osm('OSM-n1'), osm('OSM-n5')] });
  // The moderator sent it to OSM-n5; the station the import picked moved on too, this run.
  db.sql.exec(`INSERT INTO station_aliases (old_id, new_id, created_at) VALUES ('OSM-n1', 'OSM-n5', 'x'), ('OSM-w8', 'OSM-w7', 'x')`);
  db.sql.exec(constructionSql({ upsert: [], missing: [], merges: [{ from: 'OSM-n1', to: 'OSM-w8' }] }, 'y').join('\n'));
  assert.equal(db.sql.prepare(`SELECT new_id FROM station_aliases WHERE old_id = 'OSM-n1'`).get()!.new_id, 'OSM-n5');
});

test('a station a moderator merged on after the import read D1 passes on what the import brings it', () => {
  const db = d1();
  importInto(db, { planned: [], operating: [osm('OSM-w8', { lifecycle: 'operating', osm: { element: 'way/8' } }), osm('OSM-w7', { lifecycle: 'operating', osm: { element: 'way/7' } })], toConfirm: [osm('OSM-n1')] });
  db.sql.exec(`INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('u', 1, 'U', 'trusted', 'x', 'x');
    INSERT INTO comments (id, station_id, user_id, body, status, created_at) VALUES ('c', 'OSM-n1', 'u', 'x', 'published', 'x');
    INSERT INTO stations (id, source, lat, lon, status, updated_at) VALUES ('MAN-1', 'manual', 40.65, -8.61, 'merged', 'x');
    INSERT INTO station_aliases (old_id, new_id, created_at) VALUES ('MAN-1', 'OSM-n1', 'x'), ('OSM-w8', 'OSM-w7', 'x')`);
  db.sql.exec(constructionSql({ upsert: [], missing: [], merges: [{ from: 'OSM-n1', to: 'OSM-w8' }] }, 'y').join('\n'));
  assert.equal(db.sql.prepare('SELECT station_id FROM comments').get()!.station_id, 'OSM-w7');
  assert.deepEqual(db.sql.prepare('SELECT old_id, new_id FROM station_aliases ORDER BY old_id').all().map((a) => `${a.old_id} ${a.new_id}`),
    ['MAN-1 OSM-w7', 'OSM-n1 OSM-w7', 'OSM-w8 OSM-w7']);
});

test('migration 0045 writes no station row, and the moderators’ list reads by its index', () => {
  const db = d1();
  const plan = db.sql.prepare(`EXPLAIN QUERY PLAN SELECT s.id FROM stations s
    WHERE (s.status = 'missing_from_nap' OR (s.source = 'osm' AND s.status IN ('active', 'missing_from_osm'))
       OR (s.source = 'manual' AND s.status = 'active' AND s.reviewed_at IS NOT NULL)
       OR (s.source = 'lead' AND s.status IN ('active', 'missing_from_list'))) ORDER BY s.id`).all().map((r) => String(r.detail)).join('\n');
  assert.match(plan, /stations_alert_candidates/);
});
