import assert from 'node:assert/strict';
import { test } from 'node:test';

import { alertCounts, alertsJson, alertTotal, clearAlerts, type AlertsDb } from '../src/alerts.ts';
import type { AuthEnv } from '../src/auth.ts';
import type { PublishEnv } from '../src/publish.ts';
import { accountPage } from '../src/pages.ts';
import { d1 } from './d1.ts';

const T0 = '2026-01-01T00:00:00.000Z';
const SEEN = '2026-02-01T00:00:00.000Z';
const AFTER = '2026-03-01T00:00:00.000Z';

function fixture() {
  const db = d1();
  db.sql.exec(`
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('mod', 1, 'Mod', 'moderator', '${T0}', '${T0}'),
      ('old', 2, 'Old', 'contributor', '${T0}', '${T0}'),
      ('new', 3, 'New', 'contributor', '${AFTER}', '${AFTER}');
    INSERT INTO stations (id, lat, lon, status, updated_at) VALUES
      ('S1', 38.7, -9.2, 'active', '${T0}'),
      ('GONE-OLD', 38.7, -9.2, 'missing_from_nap', '${T0}'),
      ('GONE-NEW', 38.7, -9.2, 'missing_from_nap', '${AFTER}'),
      ('GONE-BARE', 38.7, -9.2, 'missing_from_nap', '${AFTER}');
    INSERT INTO photos (id, station_id, uploader_id, panoramax_id, status, created_at) VALUES
      ('p-old', 'S1', 'old', 'x1', 'pending', '${T0}'),
      ('p-new', 'S1', 'new', 'x2', 'pending', '${AFTER}'),
      ('p-done', 'S1', 'new', 'x3', 'published', '${AFTER}'),
      ('p-g1', 'GONE-OLD', 'old', 'x4', 'published', '${T0}'),
      ('p-g2', 'GONE-NEW', 'old', 'x5', 'published', '${T0}');
    INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at, lost_at) VALUES
      ('S1', 'S1', 'p-done', '${T0}', '${T0}', '${AFTER}');
    INSERT INTO comments (id, station_id, user_id, body, status, created_at) VALUES
      ('c-old', 'S1', 'old', 'a', 'pending', '${T0}'),
      ('c-new', 'S1', 'new', 'b', 'pending', '${AFTER}'),
      ('c-pub', 'S1', 'old', 'c', 'published', '${AFTER}'),
      ('c-rep', 'S1', 'old', 'd', 'reported', '${T0}'),
      ('c-rep-old', 'S1', 'old', 'e', 'reported', '${T0}');
    INSERT INTO comment_reports (comment_id, user_id, reported_at) VALUES
      ('c-rep', 'mod', '${T0}'), ('c-rep', 'new', '${AFTER}'), ('c-rep-old', 'new', '${T0}');
  `);
  return db;
}

test('alertCounts: a first look sets the mark and counts nothing', async () => {
  const db = fixture();
  const now = new Date('2026-04-01T00:00:00Z');
  assert.equal(alertTotal(await alertCounts(db as unknown as AlertsDb, 'mod', now)), 0);
  assert.equal(db.sql.prepare(`SELECT alerts_seen_at AS s FROM users WHERE id = 'mod'`).get()?.s, now.toISOString());
});

test('alertCounts: only what came in after the mark and still needs someone', async () => {
  const db = fixture();
  db.sql.exec(`UPDATE users SET alerts_seen_at = '${SEEN}' WHERE id = 'mod'`);
  // Panoramax writes its times with an offset; one before the mark, one after.
  const reports = [
    { id: 'r1', issue: 'privacy', status: 'open', ts_opened: '2026-01-15T10:00:00+00:00' },
    { id: 'r2', issue: 'privacy', status: 'open', ts_opened: '2026-02-01T01:00:00+01:00' },
    { id: 'r3', issue: 'privacy', status: 'open', ts_opened: '2026-02-20T10:00:00.123+00:00' },
  ];
  const c = await alertCounts(db as unknown as AlertsDb, 'mod', new Date(), reports);
  // GONE-BARE has no photos, so it is not in the list at all. Comments: the
  // first comment that came in after, and the one whose last report did.
  assert.deepEqual(c, { queue: 1, comments: 2, users: 1, takedowns: 1, noMain: 1, missing: 1, manual: 0 });
  await clearAlerts(db as unknown as AlertsDb, 'mod', new Date('2026-04-01T00:00:00Z'));
  assert.equal(alertTotal(await alertCounts(db as unknown as AlertsDb, 'mod', new Date(), reports)), 0);
});

test('alertCounts: pending manual stations added after the mark count until reviewed or rejected', async () => {
  const db = fixture();
  db.sql.exec(`UPDATE users SET alerts_seen_at = '${SEEN}' WHERE id = 'mod';
    INSERT INTO stations (id, name, lat, lon, source, status, added_by, added_at, reviewed_at, updated_at) VALUES
      ('MAN-OLD0000001', 'Old', 38.7, -9.1, 'manual', 'active', 'old', '${T0}', NULL, '${T0}'),
      ('MAN-NEW0000002', 'New', 38.7, -9.1, 'manual', 'active', 'new', '${AFTER}', NULL, '${AFTER}'),
      ('MAN-KEPT000003', 'Kept', 38.7, -9.1, 'manual', 'active', 'new', '${AFTER}', '${AFTER}', '${AFTER}'),
      ('MAN-REJ0000004', 'Rej', 38.7, -9.1, 'manual', 'rejected', 'new', '${AFTER}', '${AFTER}', '${AFTER}')`);
  assert.equal((await alertCounts(db as unknown as AlertsDb, 'mod')).manual, 1);
});

test('alertCounts: a new photo on a station already missing counts', async () => {
  const db = fixture();
  db.sql.exec(`UPDATE users SET alerts_seen_at = '${SEEN}' WHERE id = 'mod';
    INSERT INTO photos (id, station_id, uploader_id, panoramax_id, status, created_at) VALUES ('p-g3', 'GONE-OLD', 'old', 'x6', 'published', '${AFTER}')`);
  assert.equal((await alertCounts(db as unknown as AlertsDb, 'mod')).missing, 2);
});

test('alertsJson: 403 and the hint cleared without a staff session', async () => {
  const db = fixture();
  const env = { DB: db } as unknown as AuthEnv & PublishEnv;
  const anon = await alertsJson(new Request('https://x/conta/alertas.json'), env);
  assert.equal(anon.status, 403);
  assert.match(anon.headers.get('set-cookie') ?? '', /__Host-oop_staff=; .*Max-Age=0/);
});

test('accountPage: badges on the lists with news and the clear button', () => {
  const html = accountPage('pt', {
    user: { name: 'Mod', role: 'moderator' }, enabled: true,
    alerts: { queue: 2, comments: 0, users: 0, takedowns: 1, noMain: 0, missing: 0, manual: 3 },
  });
  assert.equal(html.match(/class="alert-badge"/g)?.length, 3);
  assert.ok(html.includes('2 novas'));
  assert.ok(html.includes('3 novas'));
  assert.ok(html.includes('name="action" value="clear_alerts"'));
  assert.ok(html.includes('id="alertas"'));
  const quiet = accountPage('pt', { user: { name: 'Mod', role: 'moderator' }, enabled: true, alerts: { queue: 0, comments: 0, users: 0, takedowns: 0, noMain: 0, missing: 0, manual: 0 } });
  assert.ok(!quiet.includes('clear_alerts'));
  const contributor = accountPage('pt', { user: { name: 'Ana', role: 'contributor' }, enabled: true });
  assert.ok(!contributor.includes('id="alertas"'));
});

test('alertCounts: a site under construction counts only when the missing page lists it', async () => {
  const db = fixture();
  db.sql.exec(`UPDATE users SET alerts_seen_at = '${SEEN}' WHERE id = 'mod';
    INSERT INTO stations (id, source, lat, lon, status, updated_at) VALUES ('OSM-w1', 'osm', 41.1, -8.6, 'active', '${T0}');
    INSERT INTO photos (id, station_id, uploader_id, panoramax_id, status, created_at) VALUES ('p-osm', 'OSM-w1', 'old', 'x7', 'published', '${AFTER}')`);
  const missing = async () => (await alertCounts(db as unknown as AlertsDb, 'mod')).missing;
  // Nothing in the NAP near it yet: the page leaves it out. The 1 is GONE-NEW.
  assert.equal(await missing(), 1);
  db.sql.exec(`INSERT INTO stations (id, lat, lon, status, updated_at) VALUES ('NAP-NEAR', 41.1, -8.6, 'active', '${T0}')`);
  assert.equal(await missing(), 2);
  db.sql.exec(`DELETE FROM stations WHERE id = 'NAP-NEAR'; UPDATE stations SET status = 'missing_from_osm' WHERE id = 'OSM-w1'`);
  assert.equal(await missing(), 2);
});

// The import never touches the row that waits, only the NAP station it adds.
test('alertCounts: a NAP station that shows up next to an older station with photos counts', async () => {
  const db = fixture();
  db.sql.exec(`UPDATE users SET alerts_seen_at = '${SEEN}' WHERE id = 'mod';
    INSERT INTO stations (id, source, lat, lon, status, reviewed_at, updated_at) VALUES ('MAN-AAAAAAAAAA', 'manual', 41.1, -8.6, 'active', '${T0}', '${T0}');
    INSERT INTO photos (id, station_id, uploader_id, panoramax_id, status, created_at) VALUES ('p-man', 'MAN-AAAAAAAAAA', 'old', 'x7', 'published', '${T0}')`);
  const missing = async () => (await alertCounts(db as unknown as AlertsDb, 'mod')).missing;
  assert.equal(await missing(), 1);
  db.sql.exec(`INSERT INTO stations (id, lat, lon, status, updated_at) VALUES ('NAP-NEAR', 41.1, -8.6, 'active', '${T0}')`);
  assert.equal(await missing(), 1, 'there since before the mark');
  db.sql.exec(`UPDATE stations SET updated_at = '${AFTER}' WHERE id = 'NAP-NEAR'`);
  assert.equal(await missing(), 2);
});
