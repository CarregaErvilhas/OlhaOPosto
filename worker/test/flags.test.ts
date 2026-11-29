// «Categoria errada?» (src/flags.ts): anonymous, Turnstile, a per-IP limit,
// one flag per photo; moderators see it at the foot of the queue and close it.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { tokenHash } from '../src/auth.ts';
import { FLAGGED_SQL, closeFlag, flagHtml, flaggedPhotos, submitFlag } from '../src/flags.ts';
import { queueHtml } from '../src/moderation.ts';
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

test('moderators see the flag at the foot of the queue and close it; a photo moved to it drops out', async () => {
  const w = await world();
  await w.post({ categoria: 'chapa' });
  const queue = await (await queueHtml('pt', new Request(`${SITE}/admin/fila`, { headers: { cookie: '__Host-oop_session=m' } }), w.env, {})).text();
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
});
