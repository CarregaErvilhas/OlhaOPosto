// The bell (src/alerts.ts) and the moderation menu: how many things wait in
// «Por tratar», the same number for every moderator.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { alertsJson } from '../src/alerts.ts';
import { tokenHash } from '../src/auth.ts';
import { inboxTotal } from '../src/inbox.ts';
import { accountPage, homePage } from '../src/pages.ts';
import { d1 } from './d1.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const T0 = '2026-01-01T00:00:00.000Z';
const PIC = '55555555-6666-7777-8888-999999999999';

async function fixture() {
  const db = d1();
  db.sql.exec(`
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('mod', 1, 'Mod', 'moderator', '${T0}', '${T0}'), ('ana', 2, 'Ana', 'contributor', '${T0}', '${T0}');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES
      ('${await tokenHash('m')}', 'mod', 'x', '2999-01-01'), ('${await tokenHash('a')}', 'ana', 'x', '2999-01-01');
    INSERT INTO stations (id, lat, lon, status, updated_at) VALUES
      ('S1', 38.7, -9.2, 'active', '${T0}'), ('GONE', 38.7, -9.2, 'missing_from_nap', '${T0}'), ('GONE-BARE', 38.7, -9.2, 'missing_from_nap', '${T0}');
    INSERT INTO stations (id, name, lat, lon, source, status, added_by, added_at, reviewed_at, updated_at) VALUES
      ('MAN-NEW0000002', 'New', 40, -9.1, 'manual', 'active', 'ana', '${T0}', NULL, '${T0}'),
      ('MAN-REJ0000004', 'Rej', 40, -9.1, 'manual', 'rejected', 'ana', '${T0}', '${T0}', '${T0}');
    INSERT INTO photos (id, station_id, uploader_id, panoramax_id, status, created_at) VALUES
      ('p-new', 'S1', 'ana', 'x2', 'pending', '${T0}'), ('p-done', 'S1', 'ana', 'x3', 'published', '${T0}'),
      ('p-more', 'S1', 'ana', 'x4', 'published', '${T0}'), ('p-gone', 'GONE', 'ana', 'x5', 'published', '${T0}');
    INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at, lost_at) VALUES
      ('S1', 'S1', 'p-done', '${T0}', NULL, '${T0}'), ('NOBODY', 'GONE', 'p-gone', '${T0}', NULL, '${T0}');
    INSERT INTO comments (id, station_id, user_id, body, status, created_at) VALUES
      ('c-new', 'S1', 'ana', 'b', 'pending', '${T0}'), ('c-rep', 'S1', 'ana', 'd', 'reported', '${T0}'), ('c-pub', 'S1', 'ana', 'c', 'published', '${T0}');
  `);
  const reports = async () => Response.json({ reports: [{ id: 'r1', issue: 'privacy', status: 'open', picture_id: PIC, ts_opened: '2026-01-15T10:00:00+00:00' }] });
  return { db, env: { DB: db, PANORAMAX_TOKEN: 'token' } as never, reports };
}

test('the total is what waits: old or new, and nothing nobody can decide on', async () => {
  const w = await fixture();
  // A photo, two comments, a removal request, S1 without its main photo, the
  // station gone from the NAP with a photo, and the one added by hand. Not the
  // lost target with no other photo, nor the station with nothing on it.
  assert.deepEqual(await inboxTotal(w.env, SITE, new Date(T0), w.reports), { total: 7 });
  w.db.sql.exec(`UPDATE photos SET status = 'removed' WHERE id = 'p-new'; UPDATE comments SET status = 'hidden' WHERE id = 'c-rep'`);
  assert.deepEqual(await inboxTotal(w.env, SITE, new Date(T0), w.reports), { total: 5 });
  // Panoramax silent: the rest still counts, marked partial.
  assert.deepEqual(await inboxTotal(w.env, SITE, new Date(T0), async () => new Response('down', { status: 503 })), { total: 4, partial: true });
});

test('alertsJson: moderators get the total; anyone else 403 and the hint cleared', async () => {
  const w = await fixture();
  const get = (cookie?: string, fetcher = w.reports) => alertsJson(new Request(`${SITE}/conta/alertas.json`, { headers: cookie ? { cookie: `__Host-oop_session=${cookie}` } : {} }), w.env, new Date(T0), fetcher as never);
  assert.deepEqual(await (await get('m')).json(), { total: 7 });
  assert.deepEqual(await (await get('m', async () => new Response('down', { status: 503 }))).json(), { total: 6, partial: true });
  for (const who of [undefined, 'a']) {
    const res = await get(who);
    assert.equal(res.status, 403);
    assert.match(res.headers.get('set-cookie') ?? '', /__Host-oop_staff=; .*Max-Age=0/);
  }
});

test('the account page: three moderation links for staff, the number left to alerts.js', () => {
  const html = accountPage('pt', { user: { name: 'Mod', role: 'moderator' }, enabled: true });
  const hub = html.slice(html.indexOf('id="alertas"'));
  assert.deepEqual([...hub.matchAll(/class="hub-item" href="([^"]+)"/g)].map((m) => m[1]), ['/admin/fila', '/admin/fotos', '/admin/utilizadores']);
  assert.match(hub, /<span class="alert-badge" data-mod-total hidden><\/span>/);
  assert.ok(hub.includes('/admin/manual') && !html.includes('clear_alerts'));
  assert.ok(!accountPage('pt', { user: { name: 'Ana', role: 'contributor' }, enabled: true }).includes('id="alertas"'));
  // The bell of every page opens the list itself.
  assert.match(html, /class="alerts-bell" href="\/admin\/fila" hidden/);
  assert.match(homePage('pt'), /class="alerts-bell" href="\/admin\/fila" hidden/);
});
