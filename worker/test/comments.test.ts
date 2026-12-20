// Comments on a station, a socket or a location (src/comments.ts): signed-in only, first comment
// moderated, a daily cap, reports from three accounts hide, the author
// deletes their own, and the API for the postos site.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, test } from 'node:test';

import { tokenHash } from '../src/auth.ts';
import {
  COMMENTS_PER_DAY, COMMENT_MAX, OPEN_SQL, RECENT_SQL, cleanBody, commentUrls, commentsAdminHtml, commentsBody, commentsSection,
  decideComment, deleteComment, myCommentsHtml, purgeDeleted, reportComment, submitComment, targetComments, type CommentTarget,
} from '../src/comments.ts';
import worker from '../src/index.ts';
import { confirmRedrawn } from '../src/locationaliases.ts';
import { rejectManualStation } from '../src/manualqueue.ts';
import { MERGE_SQL, mergeBinds } from '../src/merge.ts';
import { myPoints, ranking } from '../src/points.ts';
import { forget } from '../src/trip.ts';
import { d1 } from './d1.ts';

beforeEach(() => forget());

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const S = 'EZC-AMD-00051';
const NOW = new Date('2026-11-30T12:00:00Z');
const L = 'EST-w10';
const station = (id: string): CommentTarget => ({ kind: 'station', id });
const location = (id: string): CommentTarget => ({ kind: 'location', id });

async function world() {
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, updated_at) VALUES
      ('${S}', 'AMD-00051', 'EZC3', 'EZ', 'Posto', 38.5, -9.25, 'active', 'x'),
      ('NEW-AMD-00001', 'AMD-00001', 'EZC3', 'EZ', 'Novo', 38.5, -9.25, 'active', 'x');
    INSERT INTO stations (id, source, lat, lon, status, updated_at) VALUES ('OSM-w1', 'osm', 41.1, -8.6, 'active', 'x'),
      ('OSM-w2', 'osm', 41.1, -8.6, 'missing_from_osm', 'x'), ('OSM-w3', 'osm', 41.1, -8.6, 'merged', 'x');
    INSERT INTO stations (id, source, name, lat, lon, status, added_at, reviewed_at, updated_at) VALUES
      ('MAN-AAAAAAAAAA', 'manual', 'Por rever', 41.1, -8.6, 'active', 'x', NULL, 'x'),
      ('MAN-BBBBBBBBBB', 'manual', 'Revisto', 41.1, -8.6, 'active', 'x', 'x', 'x'),
      ('MAN-CCCCCCCCCC', 'manual', 'Rejeitado', 41.1, -8.6, 'rejected', 'x', 'x', 'x'),
      ('MAN-DDDDDDDDDD', 'manual', 'A enviar', 41.1, -8.6, 'uploading', 'x', NULL, 'x'),
      ('MAN-EEEEEEEEEE', 'manual', 'Falhou', 41.1, -8.6, 'failed', 'x', NULL, 'x');
    INSERT INTO evses (station_id, point_id, evse_id, evse_compact, connector, max_kw, dc, updated_at) VALUES
      ('${S}', 'AMD-00051-1', 'PT*EZC*E*AMD*00051*1', 'PTEZCEAMD000511', 'CCS', 50, 1, 'x'),
      ('${S}', 'AMD-00051-2', NULL, NULL, 'T2', 22, 0, 'x'),
      ('NEW-AMD-00001', 'AMD-00001-9', 'PT*EZC*E*AMD*00051*1', 'PTEZCEAMD000511', 'CCS', 50, 1, 'x');
    INSERT INTO locations (id, level, name, lat, lon, status, updated_at) VALUES
      ('${L}', 'estacao', 'Auchan', 38.5, -9.25, 'active', 'x'), ('EST-w11', 'estacao', 'Auchan novo', 38.5, -9.25, 'active', 'x'),
      ('HUB-w12', 'hub', 'Centro', 38.5, -9.25, 'dissolved', 'x');`);
  const users = [['mod', 'moderator'], ['ana', 'contributor'], ['bea', 'contributor'], ['cid', 'contributor'], ['dan', 'contributor'], ['tru', 'trusted']];
  for (const [i, [id, role]] of users.entries()) {
    db.sql.exec(`INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('${id}', ${i + 1}, '${id.toUpperCase()}', '${role}', 'x', 'x');
      INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('${await tokenHash(id)}', '${id}', 'x', '2999-01-01');`);
  }
  const env = { DB: db } as never;
  const req = (path: string, fields: Record<string, string>, who?: string, origin = SITE) => new Request(`${SITE}${path}`, {
    method: 'POST',
    headers: { origin, ...(who ? { cookie: `__Host-oop_session=${who}` } : {}) },
    body: new URLSearchParams({ lang: 'pt', ...fields }),
  });
  const post = (who: string | undefined, texto: string, posto = S, now = NOW) =>
    submitComment(req('/comentarios', { posto, texto }, who), env, now);
  const postTo = (who: string | undefined, fields: Record<string, string>) => submitComment(req('/comentarios', { texto: 'olá', ...fields }, who), env, NOW);
  const get = async (path: string, who?: string) =>
    worker.fetch(new Request(SITE + path, who ? { headers: { cookie: `__Host-oop_session=${who}` } } : {}), env, {} as never);
  const html = async (path: string, who?: string) => (await get(path, who)).text();
  const targets = () => db.sql.prepare('SELECT station_id, location_id, point_id, status FROM comments ORDER BY created_at, id').all().map((r) => ({ ...r }));
  const report = (who: string, comentario: string) => reportComment(req('/comentarios/denunciar', { comentario }, who), env, NOW);
  const decide = (who: string, comentario: string, para: string, fetcher?: (url: string, init?: RequestInit) => Promise<Response>, now = NOW) =>
    decideComment(req('/admin/comentarios/decidir', { comentario, para }, who), env, now, fetcher ?? null);
  const rows = () => db.sql.prepare('SELECT id, user_id, body, status FROM comments ORDER BY created_at, body').all().map((r) => ({ ...r })) as
    { id: string; user_id: string; body: string; status: string }[];
  return { db, env, post, postTo, get, html, targets, report, decide, rows, req };
}

// confirmar.json with one open question, about `id`.
const asks = (id: string) => async () => Response.json({ rows: [{ oop: id, lat: 38.5, lon: -9.25, raw: ['Aceita cartão?'], tasks: ['card'] }] });

const where = (r: Response) => r.headers.get('location') ?? '';

test('cleanBody: plain text, line breaks kept, control characters out, length capped', () => {
  assert.equal(cleanBody('  olá\r\n\r\n\r\n\r\nmundo \u0000‮ '), 'olá\n\nmundo');
  assert.equal(cleanBody('   '), null);
  assert.equal(cleanBody(42), null);
  assert.equal(cleanBody('é'.repeat(COMMENT_MAX)), 'é'.repeat(COMMENT_MAX));
  assert.equal(cleanBody('a'.repeat(COMMENT_MAX + 1)), null);
});

test('posting: sign-in first; an account’s first comment waits, the next publish once one is approved', async () => {
  const w = await world();
  assert.equal((await w.post('ana', 'x', S)).status, 303);
  assert.equal((await submitComment(w.req('/comentarios', { posto: S, texto: 'x' }, 'ana', 'https://evil.test'), w.env)).status, 403);
  assert.match(where(await w.post(undefined, 'olá')), /^\/auth\/osm\/login\?next=%2Fpostos%2FEZC-AMD-00051%23comentarios$/);
  w.db.sql.exec('DELETE FROM comments');

  assert.match(where(await w.post('ana', 'Primeiro')), /comentario=pendente#comentarios$/);
  assert.match(where(await w.post('ana', 'Segundo', S, new Date(NOW.getTime() + 1000))), /comentario=pendente/);
  const [first] = w.rows();
  assert.equal((await targetComments(w.env, station(S), 50)).count, 0);
  // Only moderators decide.
  assert.equal((await w.decide('bea', first.id, 'published')).status, 403);
  assert.match(where(await w.decide('mod', first.id, 'published')), /^\/admin\/comentarios\?feito=1$/);
  assert.match(where(await w.post('ana', 'Terceiro', S, new Date(NOW.getTime() + 2000))), /comentario=ok/);
  assert.deepEqual(w.rows().map((r) => [r.body, r.status]), [['Primeiro', 'published'], ['Segundo', 'pending'], ['Terceiro', 'published']]);
  // Trusted and above publish at once.
  assert.match(where(await w.post('tru', 'Confiável')), /comentario=ok/);
});

test('posting: empty, over the daily cap, or on a station with no page is refused', async () => {
  const w = await world();
  assert.match(where(await w.post('tru', '   ')), /comentario=empty/);
  for (const id of ['OSM-w3', 'MAN-CCCCCCCCCC', 'MAN-DDDDDDDDDD', 'MAN-EEEEEEEEEE']) assert.match(where(await w.post('tru', 'x', id)), /comentario=station/, id);
  assert.equal((await w.postTo('tru', {})).status, 400);
  assert.equal((await w.postTo('tru', { posto: S, local: L })).status, 400);
  assert.match(where(await w.post('tru', 'x', 'NOPE')), /comentario=station/);
  for (let i = 0; i < COMMENTS_PER_DAY; i++) await w.post('tru', `c${i}`, S, new Date(NOW.getTime() - i * 1000));
  assert.match(where(await w.post('tru', 'mais um')), /comentario=limit/);
  // Deleting one does not free a place; the cron removes it a day later.
  await deleteComment(w.req('/conta/comentarios/apagar', { comentario: w.rows()[0].id }, 'tru'), w.env);
  assert.match(where(await w.post('tru', 'outra vez')), /comentario=limit/);
  await purgeDeleted(w.env, NOW);
  assert.equal(w.rows().filter((r) => r.status === 'deleted').length, 1);
  await purgeDeleted(w.env, new Date(NOW.getTime() + 25 * 3600 * 1000));
  assert.equal(w.rows().filter((r) => r.status === 'deleted').length, 0);
  assert.match(where(await w.post('tru', 'amanhã', S, new Date(NOW.getTime() + 24 * 3600 * 1000))), /comentario=ok/);
});

test('reports: three accounts hide it until a moderator keeps it; a moderator’s report hides it for good', async () => {
  const w = await world();
  await w.post('tru', 'Mau');
  const [c] = w.rows();
  // The author cannot report their own; the same account counts once.
  await w.report('tru', c.id);
  await w.report('ana', c.id);
  await w.report('ana', c.id);
  await w.report('bea', c.id);
  assert.equal(w.rows()[0].status, 'published');
  assert.match(where(await w.report('cid', c.id)), /comentario=denuncia/);
  assert.equal(w.rows()[0].status, 'reported');
  assert.equal((await targetComments(w.env, station(S), 50)).count, 0);

  const admin = await (await commentsAdminHtml('pt', new Request(`${SITE}/admin/comentarios`, { headers: { cookie: '__Host-oop_session=mod' } }), w.env, {})).text();
  assert.match(admin, /3 denúncias/);
  assert.match(admin, /Manter \(apaga as denúncias\)/);

  await w.decide('mod', c.id, 'published');
  assert.equal(w.rows()[0].status, 'published');
  assert.equal(w.db.sql.prepare('SELECT COUNT(*) AS n FROM comment_reports').get()?.n, 0);

  await w.report('mod', c.id);
  assert.equal(w.rows()[0].status, 'hidden');
  // Not signed in: the sign-in, back to the comments.
  assert.match(where(await reportComment(w.req('/comentarios/denunciar', { comentario: c.id }), w.env)), /^\/auth\/osm\/login\?next=/);
});

test('«Os meus comentários»: every status, and only the author deletes', async () => {
  const w = await world();
  await w.post('ana', 'Meu <b>texto</b>');
  await w.post('tru', 'Outro');
  const [mine, other] = w.rows();
  const html = await (await myCommentsHtml('pt', new Request(`${SITE}/conta/comentarios`, { headers: { cookie: '__Host-oop_session=ana' } }), w.env, {})).text();
  assert.match(html, /Meu &lt;b&gt;texto&lt;\/b&gt;/);
  assert.match(html, /À espera de moderação/);
  assert.doesNotMatch(html, /Outro/);
  await deleteComment(w.req('/conta/comentarios/apagar', { comentario: other.id }, 'ana'), w.env);
  await deleteComment(w.req('/conta/comentarios/apagar', { comentario: mine.id }, 'ana'), w.env);
  assert.deepEqual(w.rows().filter((r) => r.status !== 'deleted').map((r) => r.body), ['Outro']);
  assert.deepEqual(w.rows().filter((r) => r.status === 'deleted').map((r) => r.body), ['']);
  const after = await (await myCommentsHtml('pt', new Request(`${SITE}/conta/comentarios`, { headers: { cookie: '__Host-oop_session=ana' } }), w.env, {})).text();
  assert.match(after, /Ainda não fizeste nenhum comentário/);
});

test('the account’s deletion takes its comments and reports with it', async () => {
  const w = await world();
  await w.post('tru', 'Vai');
  await w.report('ana', w.rows()[0].id);
  w.db.sql.exec(`DELETE FROM sessions WHERE user_id = 'ana'; DELETE FROM users WHERE id = 'ana'`);
  assert.equal(w.db.sql.prepare('SELECT COUNT(*) AS n FROM comment_reports').get()?.n, 0);
  w.db.sql.exec(`DELETE FROM sessions WHERE user_id = 'tru'; DELETE FROM users WHERE id = 'tru'`);
  assert.deepEqual(w.rows(), []);
});

test('API and station section: published only, newest first, escaped, count beyond the limit', async () => {
  const w = await world();
  for (let i = 0; i < 4; i++) await w.post('tru', `c${i} <script>`, S, new Date(NOW.getTime() + i * 1000));
  await w.post('ana', 'pendente');
  const body = await commentsBody(SITE, w.env, station(S), '3');
  assert.equal(body.count, 4);
  assert.deepEqual(body.results.map((c) => c.text), ['c3 <script>', 'c2 <script>', 'c1 <script>']);
  assert.equal(body.results[0].author, 'TRU');
  assert.equal(body.url, `${SITE}/postos/${S}#comentarios`);
  assert.equal((await commentsBody(SITE, w.env, station(S), '999')).results.length, 4);

  const html = commentsSection('pt', station(S), await targetComments(w.env, station(S), 2), { msg: 'pendente' });
  assert.match(html, /c3 &lt;script&gt;/);
  assert.doesNotMatch(html, /<script/i);
  assert.match(html, /Há mais 2 comentários mais antigos\./);
  assert.match(html, /um moderador vê-o antes de aparecer/);
  assert.match(html, /action="\/comentarios"/);
});

test('every query reads by index, never a whole table', () => {
  const db = d1();
  const plan = (sql: string, ...args: unknown[]) =>
    db.sql.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(args as never[])).map((r) => String(r.detail)).join('\n');
  // A scan of a partial index reads only the open (or published) rows.
  assert.match(plan(OPEN_SQL), /SCAN c USING INDEX comments_open/);
  assert.match(plan(RECENT_SQL), /SCAN c USING INDEX comments_recent/);
  for (const p of [plan(OPEN_SQL), plan(RECENT_SQL)]) assert.doesNotMatch(p, /^SCAN \w+$/m);
  assert.doesNotMatch(plan(`SELECT id FROM comments WHERE station_id = ? AND status = 'published' ORDER BY created_at DESC LIMIT 3`, S), /SCAN/);
  assert.doesNotMatch(plan(`SELECT COUNT(*) FROM comments WHERE user_id = ? AND created_at > ?`, 'a', 'b'), /SCAN/);
});

test('a merge or re-key moves the comments to the new station', async () => {
  const w = await world();
  await w.post('tru', 'Segue');
  for (const q of MERGE_SQL) w.db.sql.prepare(q).run(...(mergeBinds(q, [S, 'NEW-AMD-00001', 'mod', 'x']) as never[]));
  assert.equal((await targetComments(w.env, station('NEW-AMD-00001'), 50)).count, 1);
});

test('every station with a page takes comments, whatever its source', async () => {
  const w = await world();
  for (const id of ['OSM-w1', 'OSM-w2', 'MAN-AAAAAAAAAA', 'MAN-BBBBBBBBBB']) {
    assert.match(where(await w.post('tru', `sobre ${id}`, id)), /comentario=ok#comentarios$/, id);
    for (const path of [`/postos/${id}`, `/en/stations/${id}`]) {
      const page = await w.html(path);
      assert.match(page, /id="comentarios"/);
      assert.ok(page.includes(`sobre ${id}`));
      assert.ok(page.includes(`name="posto" value="${id}"`));
      // No sockets, so no question about them.
      assert.doesNotMatch(page, /name="tomada"/);
    }
    const body = await (await w.get(`/api/v1/stations/${id}/comments?limit=3`)).json() as { station: string; count: number; url: string; results: Record<string, unknown>[] };
    assert.deepEqual([body.station, body.count, body.url], [id, 1, `${SITE}/postos/${id}#comentarios`]);
    assert.equal(body.results[0].socket, null);
  }
});

test('sockets: a comment names one of the station’s sockets, on the page, in the lists and in the API', async () => {
  const w = await world();
  assert.match(where(await w.postTo('tru', { posto: S, tomada: 'AMD-00051-1' })), /comentario=ok/);
  assert.match(where(await w.postTo('tru', { posto: S, tomada: 'OUTRA-1' })), /comentario=socket/);
  assert.match(where(await w.postTo(undefined, { posto: S, tomada: 'AMD-00051-1' })), /next=%2Fpostos%2FEZC-AMD-00051%3Ftomada%3DAMD-00051-1%23comentarios$/);
  assert.deepEqual(w.targets(), [{ station_id: S, location_id: null, point_id: 'AMD-00051-1', status: 'published' }]);

  const page = await w.html(`/postos/${S}`);
  assert.match(page, /· <a href="#t-PTEZCEAMD000511">Tomada <code>PT\*EZC\*E\*AMD\*00051\*1<\/code><\/a>/);
  // Each socket links to the form, also one without an EVSE code.
  assert.ok(page.includes(`href="/postos/${S}?tomada=AMD-00051-1#comentarios"`));
  assert.ok(page.includes(`href="/postos/${S}?tomada=AMD-00051-2#comentarios"`));
  assert.doesNotMatch(page, / selected>/);
  // …which comes with that socket chosen, by point id or EVSE code.
  for (const asked of ['AMD-00051-1', 'PTEZCEAMD000511']) {
    assert.match(await w.html(`/en/stations/${S}?tomada=${asked}`), /<option value="AMD-00051-1" selected>CCS · 50 kW · PT\*EZC/);
  }
  assert.doesNotMatch(await w.html(`/postos/${S}?tomada=NADA`), / selected>/);

  const api = await (await w.get(`/api/v1/stations/${S}/comments`)).json() as { results: Record<string, unknown>[] };
  assert.deepEqual(api.results[0].socket, { id: 'AMD-00051-1', evse: 'PT*EZC*E*AMD*00051*1' });
  for (const list of [await w.html('/conta/comentarios', 'tru'), await w.html('/admin/comentarios', 'mod')]) {
    assert.match(list, /<strong>Posto:<\/strong> <a href="\/postos\/EZC-AMD-00051#comentarios"[^>]*>Posto<\/a> · Tomada <code>PT\*EZC/);
  }
});

test('locations: comments on the page, in both languages, the lists and the API', async () => {
  const w = await world();
  assert.match(where(await w.postTo(undefined, { local: L })), /next=%2Flocais%2FEST-w10%23comentarios$/);
  assert.equal(where(await w.postTo('tru', { local: L, texto: 'Entrada pela cave' })), `/locais/${L}?comentario=ok#comentarios`);
  assert.equal(where(await w.postTo('ana', { local: L, lang: 'en', texto: 'First' })), `/en/locations/${L}?comentario=pendente#comentarios`);
  assert.match(where(await w.postTo('tru', { local: 'EST-w99' })), /^\/locais\/EST-w99\?comentario=local/);

  for (const path of [`/locais/${L}`, `/en/locations/${L}`]) {
    const page = await w.html(path);
    assert.match(page, /Entrada pela cave/);
    assert.doesNotMatch(page, /First/);
    assert.ok(page.includes(`name="local" value="${L}"`));
    assert.doesNotMatch(page, /name="posto"|name="tomada"/);
  }
  assert.match(await w.html(`/locais/${L}?comentario=ok`), /Comentário publicado\./);
  const api = await (await w.get(`/api/v1/locations/${L}/comments?limit=3`)).json() as { location: string; count: number; url: string; results: object[] };
  assert.deepEqual([api.location, api.count, api.url], [L, 1, `${SITE}/locais/${L}#comentarios`]);
  assert.deepEqual(Object.keys(api.results[0]), ['id', 'author', 'text', 'created_at']);
  assert.equal((await w.get('/api/v1/locations/EST-w99/comments')).status, 404);

  // The moderator sees where it is, decides, and the author follows it.
  assert.match(await w.html('/admin/comentarios', 'mod'), /<strong>Local:<\/strong> <a href="\/locais\/EST-w10#comentarios"[^>]*>Auchan<\/a>/);
  const first = w.rows().find((r) => r.body === 'First')!;
  await w.decide('mod', first.id, 'published');
  assert.match(await w.html('/en/account/comments', 'ana'), /<strong>Location:<\/strong> <a href="\/en\/locations\/EST-w10#comentarios">Auchan<\/a>/);
  // Reports go back to the location; the third one hides it.
  for (const who of ['bea', 'cid', 'dan']) assert.equal(where(await w.report(who, first.id)), `/locais/${L}?comentario=denuncia#comentarios`);
  assert.equal(w.rows().find((r) => r.body === 'First')!.status, 'reported');
  // The author deletes, and the account's deletion takes the rest.
  await deleteComment(w.req('/conta/comentarios/apagar', { comentario: first.id }, 'ana'), w.env);
  assert.equal(w.rows().find((r) => r.id === first.id)!.status, 'deleted');
  w.db.sql.exec(`DELETE FROM sessions WHERE user_id = 'tru'; DELETE FROM users WHERE id = 'tru'`);
  assert.equal((await targetComments(w.env, location(L), 50)).count, 0);
});

test('a dissolved location shows the comments it has and takes no new ones', async () => {
  const w = await world();
  assert.doesNotMatch(await w.html('/locais/HUB-w12'), /id="comentarios"/);
  w.db.sql.exec(`INSERT INTO comments (id, location_id, user_id, body, status, created_at) VALUES ('c1', 'HUB-w12', 'tru', 'Antigo', 'published', 'x')`);
  const page = await w.html('/locais/HUB-w12');
  assert.match(page, /Antigo/);
  assert.match(page, /já não aceita comentários novos/);
  assert.doesNotMatch(page, /comment-form/);
  assert.match(where(await w.postTo('tru', { local: 'HUB-w12' })), /comentario=local/);
  // Back in the model, it takes them again.
  w.db.sql.exec(`UPDATE locations SET status = 'active' WHERE id = 'HUB-w12'`);
  assert.match(where(await w.postTo('tru', { local: 'HUB-w12' })), /comentario=ok/);
  assert.equal((await targetComments(w.env, location('HUB-w12'), 50)).count, 2);
});

test('a redrawn location takes the old one’s comments, and a form left open on it', async () => {
  const w = await world();
  await w.postTo('tru', { local: L, texto: 'Do antigo' });
  w.db.sql.exec(`UPDATE locations SET status = 'dissolved' WHERE id = '${L}';
    INSERT INTO location_successors (location_id, successor_id) VALUES ('${L}', 'EST-w11');`);
  const res = await confirmRedrawn(w.req('/admin/local-alias', { old: L, new: 'EST-w11' }, 'mod'), w.env, async () => new Response('{}'));
  assert.match(where(res), /alias=ok/);
  assert.deepEqual((await targetComments(w.env, location('EST-w11'), 50)).results.map((c) => c.body), ['Do antigo']);
  assert.equal(where(await w.get(`/api/v1/locations/${L}/comments?limit=3`)), '/api/v1/locations/EST-w11/comments?limit=3');
  assert.equal(where(await w.postTo('tru', { local: L, texto: 'Tarde' })), '/locais/EST-w11?comentario=ok#comentarios');
  assert.equal((await targetComments(w.env, location('EST-w11'), 50)).count, 2);
  // Redrawn again: the first id still reaches the one in use. A loop ends, refused.
  w.db.sql.exec(`INSERT INTO locations (id, level, lat, lon, status, updated_at) VALUES ('EST-w13', 'estacao', 38.5, -9.25, 'active', 'x');
    UPDATE locations SET status = 'dissolved' WHERE id = 'EST-w11';
    INSERT INTO location_aliases (old_id, new_id, created_at) VALUES ('EST-w11', 'EST-w13', 'x');`);
  assert.equal(where(await w.postTo('tru', { local: L })), '/locais/EST-w13?comentario=ok#comentarios');
  w.db.sql.exec(`UPDATE location_aliases SET new_id = '${L}' WHERE old_id = 'EST-w11'`);
  assert.match(where(await w.postTo('tru', { local: L })), /comentario=local/);
});

test('redrawn twice by moderators: the first id keeps leading to the comments when the one between comes back', async () => {
  const w = await world();
  await w.postTo('tru', { local: L, texto: 'Do primeiro' });
  w.db.sql.exec(`INSERT INTO locations (id, level, lat, lon, status, updated_at) VALUES ('EST-w13', 'estacao', 38.5, -9.25, 'active', 'x')`);
  for (const [from, to] of [[L, 'EST-w11'], ['EST-w11', 'EST-w13']]) {
    w.db.sql.exec(`UPDATE locations SET status = 'dissolved' WHERE id = '${from}';
      INSERT INTO location_successors (location_id, successor_id) VALUES ('${from}', '${to}');`);
    assert.match(where(await confirmRedrawn(w.req('/admin/local-alias', { old: from, new: to }, 'mod'), w.env, async () => new Response('{}'))), /alias=ok/);
  }
  // What the import does to a location that comes back (scripts/lib/locations.ts).
  w.db.sql.exec(`UPDATE locations SET status = 'active' WHERE id = 'EST-w11'; DELETE FROM location_aliases WHERE old_id = 'EST-w11'`);
  assert.equal(where(await w.get(`/api/v1/locations/${L}/comments`)), '/api/v1/locations/EST-w13/comments');
  assert.equal((await targetComments(w.env, location('EST-w13'), 50)).count, 1);
});

// Runs `sql` just before the Worker prepares the statement that starts with `start`.
function before(w: Awaited<ReturnType<typeof world>>, start: string, sql: string) {
  const prepare = w.db.prepare;
  w.db.prepare = ((q: string) => {
    if (q.trimStart().startsWith(start)) { w.db.prepare = prepare; w.db.sql.exec(sql); }
    return prepare(q);
  }) as typeof prepare;
}

test('an account whose only published comment is hidden while it posts waits for a moderator again', async () => {
  const w = await world();
  await w.post('ana', 'Primeiro');
  await w.decide('mod', w.rows()[0].id, 'published');
  before(w, 'INSERT INTO comments', `UPDATE comments SET status = 'hidden'`);
  assert.match(where(await w.postTo('ana', { local: L, texto: 'Segundo' })), /comentario=pendente/);
  assert.deepEqual(w.rows().map((r) => r.status), ['hidden', 'pending']);
});

test('hiding a comment that moved meanwhile drops the copy of where it is now', async (t) => {
  const w = await world();
  const gone: string[] = [];
  (globalThis as { caches?: unknown }).caches = { default: {
    match: async () => undefined, put: async () => {}, delete: async (u: string) => { gone.push(decodeURIComponent(u)); return true; },
  } };
  t.after(() => { delete (globalThis as { caches?: unknown }).caches; });
  for (const how of ['decide', 'report'] as const) {
    w.db.sql.exec('DELETE FROM comments');
    await w.postTo('tru', { local: L });
    gone.length = 0;
    before(w, 'UPDATE comments SET status', `UPDATE comments SET location_id = 'EST-w11'`);
    await (how === 'decide' ? w.decide('mod', w.rows()[0].id, 'hidden') : w.report('mod', w.rows()[0].id));
    assert.equal(w.rows()[0].status, 'hidden');
    assert.ok(gone.length && gone.every((u) => u.includes('EST-w11')), how);
  }
});

test('merges keep the comments of every source, and the socket when the new station has it', async () => {
  const w = await world();
  const merge = (from: string, to: string) => {
    for (const q of MERGE_SQL) w.db.sql.prepare(q).run(...(mergeBinds(q, [from, to, 'mod', 'x']) as never[]));
  };
  // manual → OSM → NAP, with a comment on each; then a re-key of the NAP one.
  await w.post('tru', 'manual', 'MAN-AAAAAAAAAA');
  await w.post('tru', 'osm', 'OSM-w1');
  merge('MAN-AAAAAAAAAA', 'OSM-w1');
  assert.equal((await targetComments(w.env, station('OSM-w1'), 50)).count, 2);
  merge('OSM-w1', S);
  // A form still open on the merged station sends it to the new one.
  assert.equal(where(await w.post('tru', 'tarde', 'OSM-w1')), `/postos/${S}?comentario=ok#comentarios`);
  await w.postTo('tru', { posto: S, tomada: 'AMD-00051-1', texto: 'tomada 1' });
  await w.postTo('tru', { posto: S, tomada: 'AMD-00051-2', texto: 'tomada 2' });
  merge(S, 'NEW-AMD-00001');
  // A form with a socket, open since before the merge: the same rule.
  await w.postTo('tru', { posto: S, tomada: 'AMD-00051-1', texto: 'tarde 1' });
  await w.postTo('tru', { posto: S, tomada: 'AMD-00051-2', texto: 'tarde 2' });
  const got = (await targetComments(w.env, station('NEW-AMD-00001'), 50)).results;
  // Socket 1 has the same EVSE code there under another point id; socket 2 has none.
  assert.deepEqual(Object.fromEntries(got.map((c) => [c.body, c.point_id])), {
    manual: null, osm: null, tarde: null, 'tomada 1': 'AMD-00001-9', 'tomada 2': null,
    'tarde 1': 'AMD-00001-9', 'tarde 2': null,
  });
});

test('a merge leaves out the socket when two there share its EVSE code, unless the point id is the same', async () => {
  const w = await world();
  const move = MERGE_SQL.find((q) => q.startsWith('UPDATE comments'))!;
  w.db.sql.exec(`INSERT INTO evses (station_id, point_id, evse_id, evse_compact, dc, updated_at) VALUES ('NEW-AMD-00001', 'AMD-00001-8', 'PT*EZC*E*AMD*00051*1', 'PTEZCEAMD000511', 1, 'x')`);
  await w.postTo('tru', { posto: S, tomada: 'AMD-00051-1' });
  w.db.sql.prepare(move).run(S, 'NEW-AMD-00001');
  assert.equal(w.targets()[0].point_id, null);

  const same = await world();
  same.db.sql.exec(`INSERT INTO evses (station_id, point_id, dc, updated_at) VALUES ('NEW-AMD-00001', 'AMD-00051-1', 1, 'x')`);
  await same.postTo('tru', { posto: S, tomada: 'AMD-00051-1' });
  same.db.sql.prepare(move).run(S, 'NEW-AMD-00001');
  assert.equal(same.targets()[0].point_id, 'AMD-00051-1');
});

test('rejecting a manual station hides its comments, and nobody is sent to a page that is gone', async () => {
  const w = await world();
  await w.post('ana', 'primeiro', 'MAN-AAAAAAAAAA');
  await w.post('tru', 'publicado', 'MAN-AAAAAAAAAA');
  await w.post('tru', 'outro posto');
  const res = await rejectManualStation(w.req('/admin/postos-manuais/rejeitar', { id: 'MAN-AAAAAAAAAA' }, 'mod'), w.env, async () => new Response('{}'), NOW);
  assert.match(where(res), /ok=rejected/);
  assert.deepEqual(w.rows().map((r) => [r.body, r.status]).sort(), [['outro posto', 'published'], ['primeiro', 'hidden'], ['publicado', 'hidden']]);
  // A queue left open since before the rejection cannot publish it again.
  const late = w.rows().find((r) => r.body === 'primeiro')!;
  assert.equal(where(await w.decide('mod', late.id, 'published')), '/admin/comentarios?feito=0');
  assert.match(await w.html('/admin/comentarios?feito=0', 'mod'), /continua escondido/);
  assert.equal(w.rows().find((r) => r.id === late.id)!.status, 'hidden');
  const mine = await w.html('/conta/comentarios', 'ana');
  assert.match(mine, /Por rever \(já não tem página\)/);
  assert.doesNotMatch(mine, /\/postos\/MAN-AAAAAAAAAA/);
});

// A merge or a rejection between the check and the write.
test('a comment never lands on a target that stopped taking them meanwhile', async () => {
  const w = await world();
  const prepare = w.db.prepare;
  for (const [fields, sql] of [
    [{ posto: 'OSM-w1' }, `UPDATE stations SET status = 'merged' WHERE id = 'OSM-w1'`],
    [{ posto: S }, `INSERT INTO station_aliases (old_id, new_id, created_at) VALUES ('${S}', 'NEW-AMD-00001', 'x')`],
    [{ local: L }, `UPDATE locations SET status = 'dissolved' WHERE id = '${L}'`],
  ] as [Record<string, string>, string][]) {
    w.db.prepare = ((q: string) => {
      if (q.startsWith('INSERT INTO comments')) w.db.sql.exec(sql);
      return prepare(q);
    }) as typeof prepare;
    assert.match(where(await w.postTo('tru', fields)), /comentario=(station|local)/);
  }
  assert.deepEqual(w.rows(), []);
});

test('migration 0043 keeps every comment and report, the constraints and the indexes', () => {
  const dir = join(import.meta.dirname, '..', 'migrations');
  const sql = new DatabaseSync(':memory:');
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const apply = (f: string) => sql.exec(readFileSync(join(dir, f), 'utf8'));
  files.filter((f) => f < '0043').forEach(apply);
  sql.exec(`INSERT INTO stations (id, lat, lon, updated_at) VALUES ('${S}', 38.5, -9.25, 'x');
    INSERT INTO users (id, osm_uid, osm_name, created_at, last_login_at) VALUES ('ana', 1, 'Ana', 'x', 'x'), ('mod', 2, 'Mod', 'x', 'x');
    INSERT INTO comments (id, station_id, user_id, body, status, created_at, decided_by, decided_at) VALUES
      ('c1', '${S}', 'ana', 'um', 'published', '1', 'mod', '2'), ('c2', '${S}', 'ana', 'dois', 'reported', '3', NULL, NULL), ('c3', '${S}', 'ana', '', 'deleted', '4', NULL, NULL);
    INSERT INTO comment_reports (comment_id, user_id, reported_at) VALUES ('c2', 'mod', '5');`);
  const all = (q: string) => sql.prepare(q).all().map((r) => ({ ...r }));
  const before = all('SELECT id, station_id, user_id, body, status, created_at, decided_by, decided_at FROM comments ORDER BY id');
  const indexes = () => all(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('comments', 'comment_reports') AND sql IS NOT NULL ORDER BY name`).map((r) => r.name);
  const old = indexes();
  // As D1 applies a migration: one transaction, foreign keys on.
  sql.exec('BEGIN');
  files.filter((f) => f.startsWith('0043')).forEach(apply);
  sql.exec('COMMIT');
  assert.deepEqual(all('SELECT id, station_id, user_id, body, status, created_at, decided_by, decided_at FROM comments ORDER BY id'), before);
  assert.deepEqual(all('SELECT * FROM comment_reports'), [{ comment_id: 'c2', user_id: 'mod', reported_at: '5' }]);
  assert.deepEqual(indexes(), [...old, 'comments_location'].sort());
  assert.deepEqual(all('PRAGMA foreign_key_check'), []);
  assert.deepEqual(all(`SELECT name FROM sqlite_master WHERE name LIKE '%_copy'`), []);
  // One target and only one, and a socket only with a station.
  const insert = (cols: string, values: string) => sql.exec(`INSERT INTO comments (id, user_id, body, created_at, ${cols}) VALUES ('x', 'ana', 'x', 'x', ${values})`);
  sql.exec(`INSERT INTO locations (id, level, lat, lon, updated_at) VALUES ('${L}', 'estacao', 38.5, -9.25, 'x')`);
  assert.throws(() => insert('point_id', `'p'`), /CHECK/);
  assert.throws(() => insert('station_id, location_id', `'${S}', '${L}'`), /CHECK/);
  assert.throws(() => insert('location_id, point_id', `'${L}', 'p'`), /CHECK/);
  insert('location_id', `'${L}'`);
  // The cascades still work on the rebuilt tables.
  sql.exec(`DELETE FROM comments WHERE id = 'c2'`);
  assert.deepEqual(all('SELECT * FROM comment_reports'), []);
});

test('every limit of the comments API reads a copy a purge reaches', async (t) => {
  const w = await world();
  const kept = new Map<string, Response>();
  (globalThis as { caches?: unknown }).caches = { default: {
    match: async (r: Request) => kept.get(r.url)?.clone(), put: async (r: Request, v: Response) => { kept.set(r.url, v); },
    delete: async (u: string) => kept.delete(u),
  } };
  t.after(() => { delete (globalThis as { caches?: unknown }).caches; });
  const read = async (n: number) => (await commentsBody(SITE, w.env, station(S), String(n))).results.length;
  for (let i = 0; i < 12; i++) w.db.sql.exec(`INSERT INTO comments (id, station_id, user_id, body, status, created_at) VALUES ('c${i}', '${S}', 'ana', 'x', 'published', '2026-11-0${i % 9 + 1}')`);
  for (const n of [1, 3, 10, 50]) assert.equal(await read(n), Math.min(n, 12), String(n));
  const purged = commentUrls(station(S));
  assert.ok([...kept.keys()].every((u) => purged.includes(u)), [...kept.keys()].join('\n'));
});

test('answer points: published at submit, once per target in 30 days, with failures harmless', async () => {
  const w = await world();
  const send = (who: string, posto: string, from: (url: string, init?: RequestInit) => Promise<Response>, now = NOW) =>
    submitComment(w.req('/comentarios', { posto, texto: 'Aceita, sim.' }, who), w.env, now, from);
  const total = async (who: string, now = NOW) => (await myPoints(w.db as never, who, now)).total;
  const points = () => w.db.sql.prepare('SELECT comment_id, month, created_at FROM points ORDER BY id').all().map((r) => ({ ...r }));
  // No question there, or no file: the comment goes in, without points.
  assert.match(where(await send('tru', S, asks('OSM-w1'))), /comentario=ok/);
  for (const from of [async () => { throw new Error('down'); }, async () => new Response('', { status: 500 }), async () => Response.json({ rows: {} })]) {
    forget();
    assert.match(where(await send('tru', S, from)), /comentario=ok/);
  }
  assert.equal(await total('tru'), 0);
  forget();
  await send('tru', S, asks(S));
  await send('tru', S, asks(S)); // the same station again
  assert.equal(await total('tru'), 1);
  forget();
  await send('tru', 'OSM-w1', asks('OSM-w1'));
  assert.equal(await total('tru'), 2);
  forget();
  await send('tru', S, asks(S), new Date(NOW.getTime() + 31 * 86_400_000));
  assert.equal(await total('tru'), 3);
  assert.deepEqual(points().map((p) => p.month), [NOW.toISOString().slice(0, 7), NOW.toISOString().slice(0, 7), new Date(NOW.getTime() + 31 * 86_400_000).toISOString().slice(0, 7)]);
});

test('answer points: a pending comment earns nothing until approved, and is dated then; two in 30 days count once', async () => {
  const w = await world();
  const jan1 = new Date('2026-01-01T10:00:00Z');
  const feb10 = new Date('2026-02-10T10:00:00Z');
  const feb15 = new Date('2026-02-15T10:00:00Z');
  const send = (who: string, now: Date) => submitComment(w.req('/comentarios', { posto: S, texto: 'Aceita, sim.' }, who), w.env, now, asks(S));
  const points = () => w.db.sql.prepare('SELECT comment_id, month, created_at FROM points ORDER BY id').all().map((r) => ({ ...r }));
  const total = async (who: string, now: Date) => (await myPoints(w.db as never, who, now)).total;
  await send('ana', jan1);
  assert.equal(w.rows().find((r) => r.user_id === 'ana')!.status, 'pending');
  assert.deepEqual(points(), []);
  assert.equal(await total('ana', jan1), 0);
  // Another comment by the same account on the same station, still pending.
  await send('ana', feb10);
  assert.deepEqual(points(), []);
  const [first, second] = w.rows().filter((r) => r.user_id === 'ana');
  // Approved on Feb 15: only now the point exists, dated and in the month of
  // the approval, not of the comment (Jan 1).
  await w.decide('mod', first.id, 'published', asks(S), feb15);
  assert.equal(points().length, 1);
  assert.deepEqual(points()[0], { comment_id: first.id, month: '2026-02', created_at: feb15.toISOString() });
  assert.equal(await total('ana', feb15), 1);
  // The other one approved the same day is refused: the earlier point (Feb 15)
  // is inside the 30-day window, even though its comment is from Feb 10 and
  // the first comment was created Jan 1.
  await w.decide('mod', second.id, 'published', asks(S), feb15);
  assert.equal(points().length, 1);
  assert.equal(await total('ana', feb15), 1);
  // In the other order only the second earns; the first is refused then.
  forget();
  const w2 = await world();
  const send2 = (who: string, now: Date) => submitComment(w2.req('/comentarios', { posto: S, texto: 'Aceita, sim.' }, who), w2.env, now, asks(S));
  await send2('ana', jan1);
  await send2('ana', feb10);
  const [a, b] = w2.rows().filter((r) => r.user_id === 'ana');
  await w2.decide('mod', b.id, 'published', asks(S), feb15);
  await w2.decide('mod', a.id, 'published', asks(S), feb15);
  const rows2 = w2.db.sql.prepare('SELECT comment_id FROM points ORDER BY id').all().map((r) => r.comment_id);
  assert.deepEqual(rows2, [b.id]);
  assert.equal((await myPoints(w2.db as never, 'ana', feb15)).total, 1);
});

test('answer points: approval checks the open question then; hidden does not block; deleting cascades', async () => {
  const w = await world();
  const send = (who: string, now = NOW) => submitComment(w.req('/comentarios', { posto: S, texto: 'Aceita, sim.' }, who), w.env, now, asks(S));
  const total = async (who: string, now = NOW) => (await myPoints(w.db as never, who, now)).total;
  // A first comment waits; approving without an open question gives nothing.
  await send('ana');
  const pending = w.rows().find((r) => r.user_id === 'ana')!;
  assert.equal(await total('ana'), 0);
  await w.decide('mod', pending.id, 'published', asks('OSM-w1'));
  assert.equal(w.rows().find((r) => r.id === pending.id)!.status, 'published');
  assert.equal(w.db.sql.prepare('SELECT COUNT(*) AS n FROM points').get()!.n, 0);
  // A published answer earns; hiding it does not award again, nor block another.
  forget();
  await send('tru');
  const first = w.rows().find((r) => r.user_id === 'tru')!;
  assert.equal(w.db.sql.prepare('SELECT COUNT(*) AS n FROM points').get()!.n, 1);
  await w.decide('mod', first.id, 'hidden');
  assert.equal(w.db.sql.prepare('SELECT COUNT(*) AS n FROM points').get()!.n, 1);
  assert.equal(await total('tru'), 0);
  await send('tru');
  const second = w.rows().find((r) => r.user_id === 'tru' && r.id !== first.id)!;
  assert.equal(w.db.sql.prepare('SELECT COUNT(*) AS n FROM points').get()!.n, 2);
  assert.equal(await total('tru'), 1);
  // A moderator's report hides without awarding; and the award leaves with the comment.
  forget();
  const w2 = await world();
  await submitComment(w2.req('/comentarios', { posto: S, texto: 'Sem dúvida.' }, 'tru'), w2.env, NOW, asks('OSM-w1'));
  const c = w2.rows()[0];
  await w2.report('mod', c.id);
  assert.equal(w2.rows()[0].status, 'hidden');
  assert.equal(w2.db.sql.prepare('SELECT COUNT(*) AS n FROM points').get()!.n, 0);
  w2.db.sql.exec('PRAGMA foreign_keys = ON');
  forget();
  await submitComment(w2.req('/comentarios', { posto: S, texto: 'Com dúvida.' }, 'tru'), w2.env, NOW, asks(S));
  const d = w2.rows().find((r) => r.body === 'Com dúvida.')!;
  assert.equal(w2.db.sql.prepare('SELECT COUNT(*) AS n FROM points WHERE comment_id = ?').get(d.id)!.n, 1);
  w2.db.sql.prepare('DELETE FROM comments WHERE id = ?').run(d.id);
  assert.equal(w2.db.sql.prepare('SELECT COUNT(*) AS n FROM points WHERE comment_id = ?').get(d.id)!.n, 0);
});

test('answer points: submit with waitUntil returns before the question check, and points never fail the comment', async () => {
  const w = await world();
  let release!: (r: Response) => void;
  const gate = new Promise<Response>((resolve) => { release = resolve; });
  const scheduled: Promise<unknown>[] = [];
  const ctx = { waitUntil(p: Promise<unknown>) { scheduled.push(p); } };
  const res = await submitComment(w.req('/comentarios', { posto: S, texto: 'Aceita, sim.' }, 'tru'), w.env, NOW, () => gate, ctx);
  assert.match(where(res), /comentario=ok/);
  assert.equal(scheduled.length, 1);
  assert.equal(w.db.sql.prepare('SELECT COUNT(*) AS n FROM points').get()!.n, 0);
  release(Response.json({ rows: [{ oop: S, lat: 38.5, lon: -9.25, raw: ['Aceita cartão?'], tasks: ['card'] }] }));
  await scheduled[0];
  assert.equal(w.db.sql.prepare('SELECT COUNT(*) AS n FROM points').get()!.n, 1);
  // A pending comment schedules nothing at all.
  forget();
  const pendingCalls: Promise<unknown>[] = [];
  const pendingCtx = { waitUntil(p: Promise<unknown>) { pendingCalls.push(p); } };
  let asked = 0;
  await submitComment(w.req('/comentarios', { posto: S, texto: 'À espera' }, 'ana'), w.env, NOW, async () => { asked++; return asks(S)(); }, pendingCtx);
  assert.equal(pendingCalls.length, 0);
  assert.equal(asked, 0);
  assert.equal(w.db.sql.prepare(`SELECT COUNT(*) AS n FROM points WHERE comment_id IN (SELECT id FROM comments WHERE user_id = 'ana')`).get()!.n, 0);
  // A failing question check is swallowed, not an unhandled rejection.
  forget();
  const failed: Promise<unknown>[] = [];
  const failedCtx = { waitUntil(p: Promise<unknown>) { failed.push(p); } };
  await submitComment(w.req('/comentarios', { posto: S, texto: 'Outro' }, 'tru'), w.env, NOW, async () => { throw new Error('down'); }, failedCtx);
  await Promise.all(failed);
  assert.equal(w.db.sql.prepare(`SELECT COUNT(*) AS n FROM points WHERE comment_id IN (SELECT id FROM comments WHERE body = 'Outro')`).get()!.n, 0);
});
