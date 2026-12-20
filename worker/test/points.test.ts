import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { awardAnswer, awardApproval, awardRefresh, medalFor, myPoints, ranking, setRankingOptOut } from '../src/points.ts';
import { rankingPage } from '../src/pages.ts';
import { d1 } from './d1.ts';

const NOW = new Date('2026-11-25T10:00:00Z');
const DAY = 86_400_000;

function setup() {
  const db = d1();
  db.sql.exec(`INSERT INTO stations (id, lat, lon, updated_at) VALUES ('S1', 38.7, -9.2, 'x'), ('S2', 38.8, -9.3, 'x')`);
  db.sql.exec(`INSERT INTO users (id, osm_uid, osm_name, created_at, last_login_at) VALUES
    ('ana', 1, 'Ana', 'x', 'x'), ('rui', 2, 'Rui', 'x', 'x'), ('mod', 3, 'Mod', 'x', 'x')`);
  let n = 0;
  const photo = (uploader: string, station: string, evse: string | null = null, status = 'published', kind = 'photo') => {
    const id = `p${++n}`;
    db.sql.prepare(`INSERT INTO photos (id, station_id, evse_compact, kind, uploader_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'x')`)
      .run(id, station, evse, kind, uploader, status);
    return id;
  };
  const comment = (user: string, station: string, status: string, createdAt = '2026-01-01T00:00:00Z') => {
    const id = `c${++n}`;
    db.sql.prepare(`INSERT INTO comments (id, station_id, user_id, body, status, created_at) VALUES (?, ?, ?, 'x', ?, ?)`)
      .run(id, station, user, status, createdAt);
    return id;
  };
  const answerRows = () => db.sql.prepare(`SELECT user_id, comment_id, points, reason, month, created_at FROM points WHERE reason = 'answer' ORDER BY id`).all().map((r) => ({ ...r }));
  const rows = () => db.sql.prepare('SELECT user_id, photo_id, points, reason FROM points ORDER BY id').all().map((r) => ({ ...r }));
  return { db, photo, comment, answerRows, rows };
}

test('first approved photo of a target: +2 and +3, to the author', async () => {
  const { db, photo, rows } = setup();
  const p = photo('ana', 'S1', 'PTX1');
  assert.deepEqual(await awardApproval(db, p, NOW), ['approved', 'first_photo']);
  assert.deepEqual(rows(), [
    { user_id: 'ana', photo_id: p, points: 2, reason: 'approved' },
    { user_id: 'ana', photo_id: p, points: 3, reason: 'first_photo' },
  ]);
  // Calling it again awards nothing more.
  await awardApproval(db, p, NOW);
  assert.equal(rows().length, 2);
});

test('second photo of the same target by someone else: +1 only', async () => {
  const { db, photo } = setup();
  await awardApproval(db, photo('ana', 'S1'), NOW);
  assert.deepEqual(await awardApproval(db, photo('rui', 'S1'), NOW), ['approved']);
  // A socket of the same station is another target.
  assert.deepEqual(await awardApproval(db, photo('rui', 'S1', 'PTX1'), NOW), ['approved', 'first_photo']);
});

test('the same person on the same target within 30 days counts once', async () => {
  const { db, photo } = setup();
  await awardApproval(db, photo('ana', 'S1'), NOW);
  assert.deepEqual(await awardApproval(db, photo('ana', 'S1'), new Date(NOW.getTime() + 10 * DAY)), []);
  assert.deepEqual(await awardApproval(db, photo('ana', 'S1'), new Date(NOW.getTime() + 31 * DAY)), ['approved']);
});

test('pending photos and photos with no author earn nothing', async () => {
  const { db, photo } = setup();
  assert.deepEqual(await awardApproval(db, photo('ana', 'S1', null, 'pending'), NOW), []);
  db.sql.exec(`INSERT INTO photos (id, station_id, status, created_at) VALUES ('anon', 'S1', 'published', 'x')`);
  assert.deepEqual(await awardApproval(db, 'anon', NOW), []);
});

test('answers: only accepted comments on stations earn, dated and counted from when accepted', async () => {
  const { db, comment, answerRows } = setup();
  const jan1 = new Date('2026-01-01T10:00:00Z');
  const feb10 = new Date('2026-02-10T10:00:00Z');
  const feb15 = new Date('2026-02-15T10:00:00Z');
  // A pending comment earns nothing and does not block another one.
  const a = comment('ana', 'S1', 'pending', jan1.toISOString());
  await awardAnswer(db, a, jan1);
  assert.deepEqual(answerRows(), []);
  const b = comment('ana', 'S1', 'published', feb10.toISOString());
  await awardAnswer(db, b, feb10);
  assert.equal(answerRows().length, 1);
  assert.deepEqual(answerRows()[0], {
    user_id: 'ana', comment_id: b, points: 1, reason: 'answer', month: '2026-02', created_at: feb10.toISOString(),
  });
  // Approval on Feb 15 is counted from the point's date (Feb 10), not the comment's.
  db.sql.prepare(`UPDATE comments SET status = 'published' WHERE id = ?`).run(a);
  await awardAnswer(db, a, feb15);
  assert.deepEqual(answerRows().map((r) => r.comment_id), [b]);
  // A point older than 30 days on the point's date does not block another.
  const c = comment('rui', 'S1', 'published');
  await awardAnswer(db, c, feb15);
  const d = comment('rui', 'S1', 'published');
  await awardAnswer(db, d, new Date(feb15.getTime() + 10 * DAY));
  assert.equal(answerRows().filter((r) => r.user_id === 'rui').length, 1);
  const e = comment('rui', 'S1', 'published');
  await awardAnswer(db, e, new Date(feb15.getTime() + 31 * DAY));
  assert.equal(answerRows().filter((r) => r.user_id === 'rui').length, 2);
  // A hidden answer does not block another; its point row stays but stops
  // counting; a location is another target.
  db.sql.prepare(`UPDATE comments SET status = 'hidden' WHERE id = ?`).run(b);
  const hidden = comment('ana', 'S1', 'published');
  await awardAnswer(db, hidden, feb15);
  assert.equal(answerRows().filter((r) => r.user_id === 'ana').length, 2);
  const ctx = comment('ana', 'S2', 'published');
  await awardAnswer(db, ctx, feb15);
  assert.equal(answerRows().filter((r) => r.user_id === 'ana').length, 3);
  // Calling it again does not duplicate.
  await awardAnswer(db, hidden, feb15);
  assert.equal(answerRows().filter((r) => r.comment_id === hidden).length, 1);
  // A comment on a location never earns answer points.
  db.sql.exec(`INSERT INTO locations (id, level, name, lat, lon, status, updated_at) VALUES ('L1', 'estacao', 'Local', 38.7, -9.2, 'active', 'x')`);
  db.sql.exec(`INSERT INTO comments (id, location_id, user_id, body, status, created_at) VALUES ('cloc', 'L1', 'ana', 'x', 'published', 'x')`);
  await awardAnswer(db, 'cloc', feb15);
  assert.equal(answerRows().some((r) => r.comment_id === 'cloc'), false);
});

test('answers: a reported answer still reserves the 30-day window', async () => {
  const { db, comment, answerRows } = setup();
  const feb15 = new Date('2026-02-15T10:00:00Z');
  const first = comment('rui', 'S1', 'published');
  await awardAnswer(db, first, feb15);
  db.sql.prepare(`UPDATE comments SET status = 'reported' WHERE id = ?`).run(first);
  const second = comment('rui', 'S1', 'published');
  await awardAnswer(db, second, new Date(feb15.getTime() + 10 * DAY));
  assert.deepEqual(answerRows().map((r) => r.comment_id), [first]);
  db.sql.prepare(`UPDATE comments SET status = 'published' WHERE id = ?`).run(first);
  assert.equal(answerRows().length, 1);
});

test('migration 0048 restores only approved points from before 0046', () => {
  const { db, photo } = setup();
  const old = photo('ana', 'S1');
  const fresh = photo('ana', 'S1');
  db.sql.exec(`INSERT INTO points (user_id, photo_id, points, reason, month, created_at) VALUES
    ('ana', '${old}', 2, 'approved', '2026-12', '2026-12-19T14:14:36Z'),
    ('ana', '${fresh}', 2, 'approved', '2026-12', '2026-12-19T14:16:00Z'),
    ('ana', '${fresh}', 3, 'first_photo', '2026-12', '2026-12-19T14:16:00Z')`);
  const sql = readFileSync(join(import.meta.dirname, '..', 'migrations', '0048_restore_historical_approved_points.sql'), 'utf8');
  db.sql.exec(sql);
  const rows = () => db.sql.prepare('SELECT photo_id, points, reason FROM points ORDER BY reason, created_at').all().map((r) => ({ ...r }));
  const expected = [
    { photo_id: old, points: 1, reason: 'approved' },
    { photo_id: fresh, points: 2, reason: 'approved' },
    { photo_id: fresh, points: 3, reason: 'first_photo' },
  ];
  assert.deepEqual(rows(), expected);
  db.sql.exec(sql);
  assert.deepEqual(rows(), expected);
});

test('refresh: +2 only when the replaced main photo was over 12 months old', async () => {
  const { db, photo, rows } = setup();
  const p = photo('rui', 'S1');
  assert.equal(await awardRefresh(db, p, new Date(NOW.getTime() - 200 * DAY).toISOString(), NOW), false);
  assert.equal(await awardRefresh(db, p, null, NOW), false);
  assert.equal(await awardRefresh(db, p, new Date(NOW.getTime() - 400 * DAY).toISOString(), NOW), true);
  await awardRefresh(db, p, new Date(NOW.getTime() - 400 * DAY).toISOString(), NOW);
  assert.deepEqual(rows(), [{ user_id: 'rui', photo_id: p, points: 2, reason: 'refresh' }]);
});

test('ranking: published photos only, month or all time, opt-out hidden', async () => {
  const { db, photo } = setup();
  for (const s of ['S1', 'S2']) await awardApproval(db, photo('ana', s), NOW);
  await awardApproval(db, photo('rui', 'S1', 'PTX1'), new Date('2026-10-01T00:00:00Z'));
  const hidden = photo('rui', 'S2', 'PTX2');
  await awardApproval(db, hidden, NOW);
  db.sql.prepare(`UPDATE photos SET status = 'removed' WHERE id = ?`).run(hidden);

  assert.deepEqual(await ranking(db, 'all', NOW), [
    { name: 'Ana', points: 10, photos: 2, medal: 'bronze' },
    { name: 'Rui', points: 5, photos: 1, medal: null },
  ]);
  assert.deepEqual(await ranking(db, 'month', NOW), [{ name: 'Ana', points: 10, photos: 2, medal: 'bronze' }]);
  await setRankingOptOut(db, 'ana', true);
  assert.deepEqual((await ranking(db, 'all', NOW)).map((r) => r.name), ['Rui']);
  // Still counted on the account page.
  assert.deepEqual(await myPoints(db, 'ana', NOW), { total: 10, month: 10, photos: 2, medal: 'bronze', optOut: true });
});

test('medals from the total', () => {
  assert.equal(medalFor(0), null);
  assert.equal(medalFor(10), 'bronze');
  assert.equal(medalFor(199), 'silver');
  assert.equal(medalFor(200), 'gold');
});

test('rankingPage: a table with escaped names, medals and the rules', () => {
  const html = rankingPage('pt', 'all', [{ name: '<b>x</b>', points: 60, photos: 12, medal: 'silver' }]);
  assert.ok(html.includes('<table class="ranking">'));
  assert.ok(html.includes('&lt;b&gt;x&lt;/b&gt;'));
  assert.ok(html.includes('medal-silver'));
  assert.ok(html.includes('Como se ganham pontos'));
});

test('a rating plate counts apart from the photos of the same station', async () => {
  const { db, photo } = setup();
  const a = photo('ana', 'S1');
  assert.deepEqual(await awardApproval(db, a, NOW), ['approved', 'first_photo']);
  // Same person, same station, same day: a plate is another target for points.
  const plate = photo('ana', 'S1', null, 'published', 'plate');
  assert.deepEqual(await awardApproval(db, plate, NOW), ['approved', 'first_photo']);
  const plate2 = photo('rui', 'S1', null, 'published', 'plate');
  assert.deepEqual(await awardApproval(db, plate2, NOW), ['approved']);
});
