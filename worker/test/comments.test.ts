// Comments on a station, a socket or a location (src/comments.ts): signed-in only, first comment
// moderated, a daily cap, reports from three accounts hide, the author
// deletes their own, and the API for the postos site.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { tokenHash } from '../src/auth.ts';
import {
  COMMENTS_PER_DAY, COMMENT_MAX, OPEN_SQL, RECENT_SQL, cleanBody, commentUrls, commentsAdminHtml, commentsBody, commentsSection,
  acceptCommentAnswer, commentByApi, decideComment, deleteComment, myCommentsHtml, purgeDeleted, reportComment, submitComment, targetComments, type CommentTarget,
} from '../src/comments.ts';
import worker from '../src/index.ts';
import { confirmRedrawn } from '../src/locationaliases.ts';
import { rejectManualStation } from '../src/manualqueue.ts';
import { MERGE_SQL, mergeBinds } from '../src/merge.ts';
import { myPoints, ranking } from '../src/points.ts';
import { getInbox } from './inbox.ts';
import { createToken, type TokenScope } from '../src/tokens.ts';
import { d1 } from './d1.ts';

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
  const decide = (who: string, comentario: string, para: string, now = NOW) =>
    decideComment(req('/admin/comentarios/decidir', { comentario, para }, who), env, now);
  const accept = (who: string, comentario: string, now = NOW) =>
    acceptCommentAnswer(req('/admin/comentarios/aceitar', { comentario }, who), env, now);
  const rows = () => db.sql.prepare('SELECT id, user_id, body, status FROM comments ORDER BY created_at, body').all().map((r) => ({ ...r })) as
    { id: string; user_id: string; body: string; status: string }[];
  return { db, env, post, postTo, get, html, targets, report, decide, accept, rows, req };
}

// confirmar.json with one open question, about `id`.
// What the import leaves on a station (scripts/lib/questions.ts).
const ask = (db: ReturnType<typeof d1>, id: string, extra: object = {}) =>
  db.sql.prepare('UPDATE stations SET questions = ? WHERE id = ?').run(JSON.stringify([{ id, text: ['Aceita cartão?'], hints: [], ...extra }]), id);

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

test('the API: a token that may comment does what the form does, and says it in JSON', async () => {
  const w = await world();
  const tokenOf = async (who: string, scopes: TokenScope[]) => (await createToken(w.db as never, who, { name: 'x', scopes, days: 30 }, NOW) as { token: string }).token;
  const ana = await tokenOf('ana', ['photos:send', 'comments:send']);
  const call = async (token: string | null, body: unknown, id = S, now = NOW) => {
    const r = await commentByApi(new Request(`${SITE}/api/v1/stations/${id}/comments`, {
      method: 'POST', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: typeof body === 'string' ? body : JSON.stringify(body),
    }), w.env, id, now);
    return [r.status, await r.json()] as [number, { id?: string; status?: string; station?: string; error?: string }];
  };
  assert.deepEqual(await call(null, { text: 'x' }), [403, { error: 'cross_site' }]);
  assert.deepEqual(await call('oop_wrong', { text: 'x' }), [401, { error: 'sign_in_required' }]);
  assert.deepEqual(await call(await tokenOf('ana', ['photos:send']), { text: 'x' }), [403, { error: 'missing_scope' }]);
  assert.deepEqual(await call(await tokenOf('ana', ['photos:write']), { text: 'x' }), [403, { error: 'missing_scope' }]);
  for (const bad of ['', '{', '[]', 'null', '"x"']) assert.deepEqual(await call(ana, bad), [400, { error: 'bad_body' }], bad);
  for (const text of ['  ', 7, undefined, 'x'.repeat(COMMENT_MAX + 1)]) assert.deepEqual(await call(ana, { text }), [400, { error: 'bad_text' }]);
  assert.deepEqual(await call(ana, JSON.stringify({ text: 'x'.repeat(20_000) })), [413, { error: 'payload_too_large' }]);
  for (const id of ['NOPE', 'OSM-w3', L]) assert.deepEqual(await call(ana, { text: 'x' }, id), [404, { error: 'bad_target' }], id);
  assert.deepEqual(w.rows(), []);

  // The first one waits; sent again, by a phone that did not hear back, it is the same one.
  const [status, first] = await call(ana, { text: ' Aceita \r\n' });
  assert.deepEqual([status, first.status, first.station], [201, 'pending', S]);
  assert.deepEqual(await call(ana, { text: 'Aceita' }), [200, first]);
  assert.deepEqual(w.rows().map((r) => [r.user_id, r.body, r.status]), [['ana', 'Aceita', 'pending']]);
  await w.decide('mod', first.id!, 'published');
  assert.equal((await call(ana, { text: 'Outra' }))[1].status, 'published');
  // Only a repeat is the same one: not what somebody else said, nor on another station, nor one that was hidden.
  const bea = await tokenOf('bea', ['photos:send', 'comments:send']);
  const theirs = await call(bea, { text: 'Aceita' });
  assert.deepEqual([theirs[0], theirs[1].id === first.id], [201, false]);
  const there = await call(bea, { text: 'Aceita' }, 'OSM-w1');
  assert.deepEqual([there[0], there[1].station], [201, 'OSM-w1']);
  await w.decide('mod', theirs[1].id!, 'hidden');
  assert.equal((await call(bea, { text: 'Aceita' }))[0], 201);
  // Sent twice at once: another one gets there after the look for a repeat, and before the INSERT.
  const real = w.db as unknown as { prepare(sql: string): unknown };
  let twin: Awaited<ReturnType<typeof call>> | undefined;
  const slow = Object.create(w.db as object, {
    prepare: {
      value: (sql: string) => {
        const st = real.prepare(sql) as { bind(...v: unknown[]): { first(): Promise<unknown> } };
        if (twin || !sql.includes('INSERT INTO comments')) return st;
        return { bind: (...v: unknown[]) => ({ first: async () => { twin = await call(bea, { text: 'Ao mesmo tempo' }); return st.bind(...v).first(); } }) };
      },
    },
  });
  const late = await commentByApi(new Request(`${SITE}/api/v1/stations/${S}/comments`, {
    method: 'POST', headers: { authorization: `Bearer ${bea}` }, body: '{"text":"Ao mesmo tempo"}',
  }), { DB: slow } as never, S, NOW);
  assert.equal(twin?.[0], 201);
  assert.deepEqual([late.status, await late.json()], [200, twin?.[1]]);

  // The cap is the account's, wherever it writes from, and a repeat still hears back.
  for (let i = 0; i < COMMENTS_PER_DAY - 2; i++) await w.post('ana', `c${i}`);
  assert.deepEqual(await call(ana, { text: 'mais uma' }), [429, { error: 'daily_limit' }]);
  assert.equal((await call(ana, { text: 'Aceita' }))[0], 200);

  // Too many at once, from an address or an account, stop before the database; when it is down, the token is still good.
  const asks = async (env: object) => {
    const r = await commentByApi(new Request(`${SITE}/api/v1/stations/${S}/comments`, {
      method: 'POST', headers: { authorization: `Bearer ${ana}`, 'cf-connecting-ip': '192.0.2.1' }, body: '{"text":"x"}',
    }), env as never, S, NOW);
    return [r.status, await r.json()];
  };
  const down = { prepare: () => { throw new Error('D1 down'); } };
  const only = (no: string) => ({ limit: async ({ key }: { key: string }) => ({ success: key !== no }) });
  assert.deepEqual(await asks({ DB: down, FEEDBACK_LIMIT: only('comment:192.0.2.1') }), [429, { error: 'too_fast' }]);
  assert.deepEqual(await asks({ DB: w.db, FEEDBACK_LIMIT: only('comment:ana') }), [429, { error: 'too_fast' }]);
  assert.deepEqual(await asks({ DB: down }), [503, { error: 'unavailable' }]);

  // On a station that became another one, it goes there.
  w.db.sql.exec(`INSERT INTO station_aliases (old_id, new_id, created_at) VALUES ('${S}', 'NEW-AMD-00001', 'x')`);
  const tru = await tokenOf('tru', ['photos:send', 'comments:send']);
  const [, moved] = await call(tru, { text: 'No novo' });
  assert.deepEqual([moved.station, moved.status], ['NEW-AMD-00001', 'published']);
  assert.deepEqual(await call(tru, { text: 'No novo' }), [200, moved]);

  // The route itself.
  const today = (await createToken(w.db as never, 'mod', { name: 'x', scopes: ['comments:send'], days: 30 }) as { token: string }).token;
  const routed = await worker.fetch(new Request(`${SITE}/api/v1/stations/OSM-w1/comments`, {
    method: 'POST', headers: { authorization: `Bearer ${today}` }, body: JSON.stringify({ text: 'Pela rota' }),
  }), w.env, {} as never);
  assert.equal(routed.status, 201);
  assert.ok(w.targets().some((t) => t.station_id === 'OSM-w1'));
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

  const admin = await (await getInbox(w.env, 'mod', '?tipo=comentarios')).text();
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

test('a concurrent comment racing at the daily cap cannot overshoot COMMENTS_PER_DAY', async () => {
  const w = await world();
  for (let i = 0; i < COMMENTS_PER_DAY - 1; i++) {
    assert.match(where(await w.post('tru', `c${i}`)), /comentario=ok/);
  }
  const prepare = w.db.prepare;
  let raced = false;
  w.db.prepare = ((q: string) => {
    if (!raced && q.startsWith('INSERT INTO comments')) {
      raced = true;
      w.db.sql.exec(
        `INSERT INTO comments (id, station_id, user_id, body, status, created_at)
         VALUES ('race-fill', '${S}', 'tru', 'raced', 'published', '${NOW.toISOString()}')`,
      );
    }
    return prepare(q);
  }) as typeof prepare;
  const res = await w.post('tru', 'overshoot');
  assert.match(where(res), /comentario=limit/);
  assert.equal(w.rows().length, COMMENTS_PER_DAY);
});

test('per-minute FEEDBACK_LIMIT on POST /comentarios redirects with rate (not daily limit)', async () => {
  const w = await world();
  const env = { ...(w.env as object), FEEDBACK_LIMIT: { async limit() { return { success: false }; } } } as never;
  const req = new Request(`${SITE}/comentarios`, {
    method: 'POST',
    headers: { origin: SITE, cookie: '__Host-oop_session=tru', 'cf-connecting-ip': '192.0.2.5' },
    body: new URLSearchParams({ lang: 'pt', posto: S, texto: 'ola' }),
  });
  const res = await submitComment(req, env, NOW);
  assert.match(where(res), /comentario=rate/);
  assert.match(commentsSection('pt', station(S), { count: 0, results: [] }, { msg: 'rate' }), /Demasiados comentários seguidos/);
  assert.match(commentsSection('en', station(S), { count: 0, results: [] }, { msg: 'rate' }), /Too many comments in a row/);
  assert.equal(w.rows().length, 0);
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

test('answer points: only a moderator accepting a published station comment awards, once, dated then', async () => {
  const w = await world();
  const points = () => w.db.sql.prepare(`SELECT comment_id, user_id, month, created_at FROM points WHERE reason = 'answer' ORDER BY id`).all().map((r) => ({ ...r }));
  const total = async (who: string, now = NOW) => (await myPoints(w.db as never, who, now)).total;
  const send = (who: string, texto: string, posto = S, now = NOW) =>
    submitComment(w.req('/comentarios', { posto, texto }, who), w.env, now);
  // Publishing alone awards nothing; only a moderator can accept it.
  assert.match(where(await send('tru', 'Aceita, sim.')), /comentario=ok/);
  const c1 = w.rows().find((r) => r.body === 'Aceita, sim.')!;
  assert.deepEqual(points(), []);
  assert.equal((await w.accept('bea', c1.id)).status, 403);
  assert.equal((await acceptCommentAnswer(w.req('/admin/comentarios/aceitar', { comentario: c1.id }, 'mod', 'https://evil.test'), w.env, NOW)).status, 403);
  const adminBefore = await w.html('/admin/comentarios', 'mod');
  assert.match(adminBefore, /action="\/admin\/comentarios\/aceitar"/);
  assert.match(adminBefore, /Aceitar resposta/);
  // Nothing asked there, or only where someone already found nothing: not accepted, no points.
  ask(w.db, 'OSM-w1');
  assert.match(where(await w.accept('mod', c1.id)), /resposta=sem$/);
  ask(w.db, S, { lead: true, empty: true });
  assert.match(where(await w.accept('mod', c1.id)), /resposta=sem$/);
  assert.deepEqual(points(), []);
  assert.equal((w.db.sql.prepare('SELECT answer_accepted_at FROM comments WHERE id = ?').get(c1.id) as { answer_accepted_at: string | null }).answer_accepted_at, null);
  // Accepting marks it, awards +1 dated at acceptance, and is idempotent.
  ask(w.db, S);
  assert.match(where(await w.accept('mod', c1.id)), /resposta=ok$/);
  assert.deepEqual(points(), [{ comment_id: c1.id, user_id: 'tru', month: NOW.toISOString().slice(0, 7), created_at: NOW.toISOString() }]);
  assert.equal(await total('tru'), 1);
  const accepted = w.db.sql.prepare('SELECT answer_accepted_at, answer_accepted_by FROM comments WHERE id = ?').get(c1.id) as { answer_accepted_at: string; answer_accepted_by: string };
  assert.equal(accepted.answer_accepted_at, NOW.toISOString());
  assert.equal(accepted.answer_accepted_by, 'mod');
  assert.match(where(await w.accept('mod', c1.id)), /resposta=ja$/);
  assert.equal(points().length, 1);
  const adminAfter = await w.html('/admin/comentarios', 'mod');
  assert.match(adminAfter, /Resposta aceite/);
  assert.doesNotMatch(adminAfter, /\/admin\/comentarios\/aceitar/);
  assert.match(await w.html('/admin/comentarios?resposta=ok', 'mod'), /Resposta aceite\./);
  // The 30-day window is measured on acceptance dates.
  await send('tru', 'Segunda resposta');
  const c2 = w.rows().find((r) => r.body === 'Segunda resposta')!;
  const tenDays = new Date(NOW.getTime() + 10 * 86_400_000);
  assert.match(where(await w.accept('mod', c2.id, tenDays)), /resposta=ok$/);
  assert.equal(points().length, 1);
  await send('tru', 'Terceira resposta');
  const c3 = w.rows().find((r) => r.body === 'Terceira resposta')!;
  const thirtyOneDays = new Date(NOW.getTime() + 31 * 86_400_000);
  assert.match(where(await w.accept('mod', c3.id, thirtyOneDays)), /resposta=ok$/);
  assert.equal(points().length, 2);
  assert.equal(points()[1].month, thirtyOneDays.toISOString().slice(0, 7));
  assert.equal(await total('tru', thirtyOneDays), 2);
  // Locations never earn answer points.
  assert.match(where(await submitComment(w.req('/comentarios', { local: L, texto: 'Sobre o local' }, 'tru'), w.env, NOW)), /comentario=ok/);
  const local = w.rows().find((r) => r.body === 'Sobre o local')!;
  assert.match(where(await w.accept('mod', local.id)), /resposta=local$/);
  assert.equal(points().length, 2);
  assert.equal((w.db.sql.prepare('SELECT answer_accepted_at FROM comments WHERE id = ?').get(local.id) as { answer_accepted_at: string | null }).answer_accepted_at, null);
  // Hidden or deleted comments cannot be accepted.
  await send('tru', 'Escondida', 'OSM-w1');
  const hidden = w.rows().find((r) => r.body === 'Escondida')!;
  await w.decide('mod', hidden.id, 'hidden');
  assert.match(where(await w.accept('mod', hidden.id)), /resposta=estado$/);
  await send('tru', 'Apagada', 'OSM-w1');
  const deleted = w.rows().find((r) => r.body === 'Apagada')!;
  w.db.sql.prepare(`UPDATE comments SET status = 'deleted', body = '' WHERE id = ?`).run(deleted.id);
  assert.match(where(await w.accept('mod', deleted.id)), /resposta=estado$/);
  // Accepting, then hiding, removes the point from the account and ranking.
  await send('tru', 'Boa resposta', 'OSM-w1');
  const good = w.rows().find((r) => r.body === 'Boa resposta')!;
  assert.match(where(await w.accept('mod', good.id)), /resposta=ok$/);
  assert.equal(await total('tru'), 3);
  await w.decide('mod', good.id, 'hidden');
  assert.equal(await total('tru'), 2);
  assert.equal((await ranking(w.db as never, 'all', NOW)).some((r) => r.name === 'TRU' && r.points > 2), false);
  // Deleting a comment takes its answer point with it.
  w.db.sql.exec('PRAGMA foreign_keys = ON');
  w.db.sql.prepare('DELETE FROM comments WHERE id = ?').run(good.id);
  assert.equal((w.db.sql.prepare(`SELECT COUNT(*) AS n FROM points WHERE comment_id = ?`).get(good.id) as { n: number }).n, 0);
});

test('answer points: pending approval awards nothing; acceptance dates the point and finds aliases', async () => {
  const w = await world();
  const jan1 = new Date('2026-01-01T10:00:00Z');
  const feb10 = new Date('2026-02-10T10:00:00Z');
  const feb15 = new Date('2026-02-15T10:00:00Z');
  const points = () => w.db.sql.prepare(`SELECT comment_id, user_id, month, created_at FROM points WHERE reason = 'answer' ORDER BY id`).all().map((r) => ({ ...r }));
  await submitComment(w.req('/comentarios', { posto: S, texto: 'Primeira' }, 'ana'), w.env, jan1);
  const first = w.rows().find((r) => r.body === 'Primeira')!;
  assert.equal(first.status, 'pending');
  // A legacy point written at submit by the old Worker is removed on publish,
  // so approving alone still awards nothing.
  w.db.sql.prepare(`INSERT INTO points (user_id, comment_id, points, reason, month, created_at) VALUES ('ana', ?, 1, 'answer', '2025-12', '2025-12-01T00:00:00Z')`).run(first.id);
  await w.decide('mod', first.id, 'published', feb10);
  assert.equal(w.rows().find((r) => r.id === first.id)!.status, 'published');
  assert.deepEqual(points(), []);
  assert.equal((await myPoints(w.db as never, 'ana', feb10)).total, 0);
  ask(w.db, S);
  // Acceptance after publication dates and counts the point then.
  assert.match(where(await w.accept('mod', first.id, feb15)), /resposta=ok$/);
  assert.deepEqual(points(), [{ comment_id: first.id, user_id: 'ana', month: '2026-02', created_at: feb15.toISOString() }]);
  assert.equal((await myPoints(w.db as never, 'ana', feb15)).total, 1);
  // A question still on the old id counts after a merge by hand, until the next
  // import: the comment lives on the new station.
  w.db.sql.exec(`INSERT INTO station_aliases (old_id, new_id, created_at) VALUES ('${S}', 'NEW-AMD-00001', 'x')`);
  await submitComment(w.req('/comentarios', { posto: 'NEW-AMD-00001', texto: 'Alias' }, 'tru'), w.env, feb15);
  const aliasComment = w.rows().find((r) => r.body === 'Alias')!;
  assert.match(where(await w.accept('mod', aliasComment.id, feb15)), /resposta=ok$/);
  assert.equal(points().filter((p) => p.comment_id === aliasComment.id).length, 1);
});
