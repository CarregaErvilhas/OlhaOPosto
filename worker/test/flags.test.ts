// «Categoria errada?» (src/flags.ts): anonymous, Turnstile, a per-IP limit,
// one flag per photo; moderators see it at the foot of the queue and close it.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { tokenHash } from '../src/auth.ts';
import { FLAGGED_SQL, closeFlag, flagHtml, flaggedPhotos, moveFlagged, submitFlag } from '../src/flags.ts';
import { movePhoto } from '../src/move.ts';
import { getInbox } from './inbox.ts';
import { d1 } from './d1.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const S = 'EZC-AMD-00051';
const PHOTO = '11111111-2222-3333-4444-555555555555';
const NOW = new Date('2026-11-29T12:00:00Z');

async function world(limitOk = true) {
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, updated_at) VALUES
      ('${S}', 'AMD-00051', 'EZC3', 'EZ', 'Posto', 38.5, -9.25, 'active', 'x');
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('mod', 1, 'Mo', 'moderator', 'x', 'x'), ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES
      ('${await tokenHash('m')}', 'mod', 'x', '2999-01-01'), ('${await tokenHash('a')}', 'ana', 'x', '2999-01-01');
    INSERT INTO photos (id, station_id, uploader_id, panoramax_set, panoramax_id, credit, status, created_at, approved_at) VALUES
      ('${PHOTO}', '${S}', 'ana', 's', 'p', 'Ana', 'published', 'x', 'x');`);
  const verified: string[] = [];
  const env = {
    DB: db, TURNSTILE_SITEKEY: 'site', TURNSTILE_SECRET: 'secret',
    FLAG_LIMIT: { limit: async () => ({ success: limitOk }) },
  } as never;
  const fetcher = async (url: string) => {
    verified.push(url);
    return Response.json({ success: true, hostname: 'olhaoposto.ocarroeletrico.com', action: 'category' });
  };
  const post = (fields: Record<string, string>, origin = SITE) => submitFlag(new Request(`${SITE}/categoria-errada`, {
    method: 'POST', headers: { origin, 'cf-connecting-ip': '192.0.2.1' },
    body: new URLSearchParams({ lang: 'pt', foto: PHOTO, 'cf-turnstile-response': 'tok', ...fields }),
  }), env, fetcher, NOW);
  const rows = () => db.sql.prepare('SELECT photo_id, suggested, flagged_at FROM photo_flags').all().map((r) => ({ ...r }));
  return { db, env, post, rows, verified };
}

test('the form: the categories other than the photo’s own, with Turnstile', async () => {
  const { env } = await world();
  const html = await (await flagHtml('pt', new Request(`${SITE}/categoria-errada?foto=${PHOTO}`), env, {})).text();
  assert.match(html, /Agora está em <strong>Posto<\/strong>/);
  assert.doesNotMatch(html, /value="posto"/);
  assert.match(html, /value="chapa"/);
  assert.match(html, /data-action="category"/);
  assert.match(await (await flagHtml('en', new Request(`${SITE}/en/wrong-category?foto=nope`), env, {})).text(), /no published photo/);
});

test('one flag per photo, nothing about who sent it; refused without Turnstile, over the limit or to the same category', async () => {
  const w = await world();
  assert.equal((await w.post({ categoria: 'chapa' }, 'https://evil.test')).status, 403);
  assert.match((await w.post({ categoria: 'posto' })).headers.get('location') ?? '', /erro=bad/);
  assert.equal(w.verified.length, 0);
  assert.match((await w.post({ categoria: 'chapa' })).headers.get('location') ?? '', /ok=1/);
  // Again, with another suggestion: the first stays, nothing more written.
  await w.post({ categoria: 'tomada' });
  assert.deepEqual(w.rows(), [{ photo_id: PHOTO, suggested: 'chapa', flagged_at: NOW.toISOString() }]);
  const cols = w.db.sql.prepare('SELECT name FROM pragma_table_info(?)').all('photo_flags').map((r) => r.name);
  assert.deepEqual(cols, ['photo_id', 'suggested', 'flagged_at']);

  const limited = await world(false);
  assert.match((await limited.post({ categoria: 'chapa' })).headers.get('location') ?? '', /erro=limit/);
  assert.deepEqual(limited.rows(), []);
});

test('moderators see the flag in «Por tratar» and close it; a photo moved to it drops out', async () => {
  const w = await world();
  await w.post({ categoria: 'chapa' });
  const queue = await (await getInbox(w.env, 'm')).text();
  assert.match(queue, /Está em Posto; sugerem Chapa\./);
  assert.match(queue, /href="\/admin\/fotos\?posto=EZC-AMD-00051"/);
  // From photo_flags, each photo by primary key.
  const plan = w.db.sql.prepare(`EXPLAIN QUERY PLAN ${FLAGGED_SQL}`).all().map((r) => String(r.detail)).join('\n');
  assert.doesNotMatch(plan, /SCAN (p|s)\b/);
  // Moved to the suggested category: no longer listed.
  w.db.sql.exec(`UPDATE photos SET kind = 'plate' WHERE id = '${PHOTO}'`);
  assert.equal((await flaggedPhotos(w.env as never)).length, 0);
  w.db.sql.exec(`UPDATE photos SET kind = 'photo' WHERE id = '${PHOTO}'`);
  const close = (cookie: string) => closeFlag(new Request(`${SITE}/admin/categoria-errada`, {
    method: 'POST', headers: { origin: SITE, cookie: `__Host-oop_session=${cookie}` }, body: new URLSearchParams({ photo: PHOTO, lang: 'pt' }),
  }), w.env);
  assert.equal((await close('a')).status, 403);
  assert.equal(w.rows().length, 1);
  assert.match((await close('m')).headers.get('location') ?? '', /categoria-errada=ok/);
  assert.deepEqual(w.rows(), []);
  // Written down for the history: the category was right.
  assert.deepEqual({ ...w.db.sql.prepare('SELECT kind, subject, place, decision, detail, decided_by FROM moderation_log').get() },
    { kind: 'flag', subject: PHOTO, place: S, decision: 'right', detail: 'chapa', decided_by: 'mod' });
  // Closing again after it is gone writes no duplicate log row.
  assert.match((await close('m')).headers.get('location') ?? '', /categoria-errada=ok/);
  assert.equal((w.db.sql.prepare('SELECT COUNT(*) AS n FROM moderation_log').get() as { n: number }).n, 1);
});

test('one button moves the photo to the category suggested; a socket or a main photo opens its place instead', async () => {
  const w = await world();
  const move = (cookie: string, origin = SITE) => moveFlagged(new Request(`${SITE}/admin/categoria-errada/mover`, {
    method: 'POST', headers: { origin, cookie: `__Host-oop_session=${cookie}` }, body: new URLSearchParams({ photo: PHOTO, lang: 'pt' }),
  }), w.env, async () => new Response('{}'), NOW);
  const kind = () => (w.db.sql.prepare('SELECT kind FROM photos WHERE id = ?').get(PHOTO) as { kind: string }).kind;
  const page = async () => (await getInbox(w.env, 'm')).text();
  await w.post({ categoria: 'chapa' });
  assert.match(await page(), /action="\/admin\/categoria-errada\/mover\?v=tudo"/);
  assert.equal((await move('a')).status, 403);
  assert.equal((await move('m', 'https://evil.test')).status, 403);
  // The main photo needs a successor, which this button does not ask for.
  w.db.sql.exec(`INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at) VALUES ('${S}', '${S}', '${PHOTO}', 'x', 'x')`);
  assert.match((await move('m')).headers.get('location') ?? '', /categoria-errada=erro/);
  const main = await page();
  assert.ok(!main.includes('/admin/categoria-errada/mover') && main.includes('onde escolhes a substituta'));
  assert.equal(kind(), 'photo');
  w.db.sql.exec('DELETE FROM selections');
  assert.match((await move('m')).headers.get('location') ?? '', /categoria-errada=movida/);
  assert.equal(kind(), 'plate');
  assert.ok(!(await page()).includes('Categoria errada?</span>'));
  // For a socket, someone has to say which one.
  w.db.sql.exec(`UPDATE photo_flags SET suggested = 'tomada'`);
  assert.match((await move('m')).headers.get('location') ?? '', /categoria-errada=erro/);
  assert.match(await page(), /Escolhe a tomada em «Gerir um sítio»/);
});

test('movePhoto with notMain refuses in the write if the photo became main meanwhile', async () => {
  const w = await world();
  const mod = { id: 'mod', osmUid: 1, name: 'Mo', role: 'moderator' as const };
  w.db.sql.exec(`INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at) VALUES ('${S}', '${S}', '${PHOTO}', 'x', 'x')`);
  const r1 = await movePhoto(w.env, mod, PHOTO, { category: 'chapa' }, async () => new Response('{}'), NOW, undefined, { notMain: true });
  assert.deepEqual(r1, { error: 'stale', status: 409 });
  assert.equal((w.db.sql.prepare('SELECT kind FROM photos WHERE id = ?').get(PHOTO) as { kind: string }).kind, 'photo');
  // Even if the selection arrives between movePhoto's read and its batch UPDATE.
  w.db.sql.exec('DELETE FROM selections');
  const realBatch = w.db.batch.bind(w.db);
  let raced = false;
  w.db.batch = (stmts: Parameters<typeof realBatch>[0]) => {
    if (!raced) {
      raced = true;
      w.db.sql.exec(`INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at) VALUES ('${S}', '${S}', '${PHOTO}', 'y', 'y')`);
    }
    return realBatch(stmts);
  };
  const r2 = await movePhoto(w.env, mod, PHOTO, { category: 'chapa' }, async () => new Response('{}'), NOW, undefined, { notMain: true });
  assert.deepEqual(r2, { error: 'stale', status: 409 });
  assert.equal((w.db.sql.prepare('SELECT kind FROM photos WHERE id = ?').get(PHOTO) as { kind: string }).kind, 'photo');
});
