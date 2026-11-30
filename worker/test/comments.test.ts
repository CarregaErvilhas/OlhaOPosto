// Comments on a station (src/comments.ts): signed-in only, first comment
// moderated, a daily cap, reports from three accounts hide, the author
// deletes their own, and the API for the postos site.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { tokenHash } from '../src/auth.ts';
import {
  COMMENTS_PER_DAY, COMMENT_MAX, OPEN_SQL, RECENT_SQL, cleanBody, commentsAdminHtml, commentsBody, commentsSection,
  decideComment, deleteComment, myCommentsHtml, purgeDeleted, reportComment, stationComments, submitComment,
} from '../src/comments.ts';
import { MERGE_SQL, mergeBinds } from '../src/merge.ts';
import { d1 } from './d1.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const S = 'EZC-AMD-00051';
const NOW = new Date('2026-11-30T12:00:00Z');

async function world() {
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, updated_at) VALUES
      ('${S}', 'AMD-00051', 'EZC3', 'EZ', 'Posto', 38.5, -9.25, 'active', 'x'),
      ('NEW-AMD-00001', 'AMD-00001', 'EZC3', 'EZ', 'Novo', 38.5, -9.25, 'active', 'x');
    INSERT INTO stations (id, source, lat, lon, status, updated_at) VALUES ('OSM-w1', 'osm', 41.1, -8.6, 'active', 'x');`);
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
  const report = (who: string, comentario: string) => reportComment(req('/comentarios/denunciar', { comentario }, who), env, NOW);
  const decide = (who: string, comentario: string, para: string) => decideComment(req('/admin/comentarios/decidir', { comentario, para }, who), env, NOW);
  const rows = () => db.sql.prepare('SELECT id, user_id, body, status FROM comments ORDER BY created_at, body').all().map((r) => ({ ...r })) as
    { id: string; user_id: string; body: string; status: string }[];
  return { db, env, post, report, decide, rows, req };
}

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
  assert.equal((await stationComments(w.env, S, 50)).count, 0);
  // Only moderators decide.
  assert.equal((await w.decide('bea', first.id, 'published')).status, 403);
  assert.match(where(await w.decide('mod', first.id, 'published')), /^\/admin\/comentarios\?feito=1$/);
  assert.match(where(await w.post('ana', 'Terceiro', S, new Date(NOW.getTime() + 2000))), /comentario=ok/);
  assert.deepEqual(w.rows().map((r) => [r.body, r.status]), [['Primeiro', 'published'], ['Segundo', 'pending'], ['Terceiro', 'published']]);
  // Trusted and above publish at once.
  assert.match(where(await w.post('tru', 'Confiável')), /comentario=ok/);
});

test('posting: empty, over the daily cap, or on a station under construction is refused', async () => {
  const w = await world();
  assert.match(where(await w.post('tru', '   ')), /comentario=empty/);
  assert.match(where(await w.post('tru', 'x', 'OSM-w1')), /comentario=station/);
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
  assert.equal((await stationComments(w.env, S, 50)).count, 0);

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
  const body = await commentsBody(SITE, w.env, S, '3');
  assert.equal(body.count, 4);
  assert.deepEqual(body.results.map((c) => c.text), ['c3 <script>', 'c2 <script>', 'c1 <script>']);
  assert.equal(body.results[0].author, 'TRU');
  assert.equal(body.url, `${SITE}/postos/${S}#comentarios`);
  assert.equal((await commentsBody(SITE, w.env, S, '999')).results.length, 4);

  const html = commentsSection('pt', S, await stationComments(w.env, S, 2), 'pendente');
  assert.match(html, /c3 &lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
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
  assert.equal((await stationComments(w.env, 'NEW-AMD-00001', 50)).count, 1);
});
