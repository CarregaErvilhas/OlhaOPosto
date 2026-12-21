// Migration 0042 gives the points awardApproval would have given, once.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { awardApproval } from '../src/points.ts';
import { d1 } from './d1.ts';

const SQL = readFileSync(join(import.meta.dirname, '..', 'migrations', '0042_points_backfill.sql'), 'utf8');

type Photo = [id: string, user: string | null, station: string, evse: string | null, kind: string, location: string | null, at: string, status?: string];
const before: Photo[] = [
  ['old-ana', 'ana', 'S1', null, 'photo', null, '2026-12-01T10:00:00.000Z'],
  ['ancient-ana', 'ana', 'S2', null, 'photo', null, '2026-11-01T10:00:00.000Z'],
  ['loc-ana', 'ana', 'S1', null, 'photo', 'L1', '2026-12-02T10:00:00.000Z'],
];
const missed: Photo[] = [
  ['a-recent', 'ana', 'S1', null, 'photo', null, '2026-12-14T13:00:00.000Z'], // nothing: 30 days
  ['b-other', 'rui', 'S1', null, 'photo', null, '2026-12-14T13:01:00.000Z'], // +1
  ['c-over30', 'ana', 'S2', null, 'photo', null, '2026-12-14T13:02:00.000Z'], // +1
  ['z-socket', 'ana', 'S1', 'PTX1', 'photo', null, '2026-12-14T21:00:00.000Z'], // +1 +3
  ['d-socket2', 'ana', 'S1', 'PTX1', 'photo', null, '2026-12-14T21:01:00.000Z'], // nothing: same target
  ['e-socket-rui', 'rui', 'S1', 'PTX1', 'photo', null, '2026-12-14T21:02:00.000Z'], // +1
  ['f-plate', 'ana', 'S1', null, 'plate', null, '2026-12-14T21:03:00.000Z'], // +1 +3
  ['g-loc', 'ana', 'S2', null, 'photo', 'L1', '2026-12-14T21:04:00.000Z'], // nothing: location
  ['h-loc2', 'rui', 'S1', null, 'photo', 'L2', '2026-12-14T21:05:00.000Z'], // +1 +3
  ['i-loc2', 'rui', 'S2', null, 'photo', 'L2', '2026-12-14T21:06:00.000Z'], // nothing: location
  ['j-removed', 'rui', 'S2', 'PTX9', 'photo', null, '2026-12-14T21:07:00.000Z', 'removed'],
  ['k-anon', null, 'S2', 'PTX8', 'photo', null, '2026-12-14T21:08:00.000Z'],
];

function setup() {
  const db = d1();
  db.sql.exec(`INSERT INTO stations (id, lat, lon, updated_at) VALUES ('S1', 38.7, -9.2, 'x'), ('S2', 38.8, -9.3, 'x');
    INSERT INTO locations (id, level, lat, lon, updated_at) VALUES ('L1', 'area', 38.7, -9.2, 'x'), ('L2', 'area', 38.7, -9.2, 'x');
    INSERT INTO users (id, osm_uid, osm_name, created_at, last_login_at) VALUES ('ana', 1, 'Ana', 'x', 'x'), ('rui', 2, 'Rui', 'x', 'x')`);
  const add = ([id, user, station, evse, kind, location, at, status = 'published']: Photo) =>
    db.sql.prepare(`INSERT INTO photos (id, uploader_id, station_id, evse_compact, kind, location_id, approved_at, created_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, user, station, evse, kind, location, at, at, status);
  const rows = () => db.sql.prepare('SELECT user_id, photo_id, points, reason, month, created_at FROM points ORDER BY created_at, photo_id, points')
    .all().map((r) => ({ ...r }));
  return { db, add, rows };
}

test('the backfill matches awardApproval, and running it again adds nothing', async () => {
  const live = setup();
  for (const p of [...before, ...missed]) {
    live.add(p);
    await awardApproval(live.db, p[0], new Date(p[6]));
  }
  const late = setup();
  for (const p of before) {
    late.add(p);
    await awardApproval(late.db, p[0], new Date(p[6]));
  }
  for (const p of missed) late.add(p);
  const had = late.rows().length;
  // 0042 ran while an approved photo was worth 1; 0046 raised them all to 2.
  late.db.sql.exec(SQL.replace("('approved', 1)", "('approved', 2)"));
  assert.deepEqual(late.rows(), live.rows());
  assert.equal(late.rows().length - had, 9);
  late.db.sql.exec(SQL);
  assert.deepEqual(late.rows(), live.rows());
});

test('photos outside the bounds and photos with their points are left alone', async () => {
  const { db, add, rows } = setup();
  add(['early', 'ana', 'S1', null, 'photo', null, '2026-12-14T12:46:59.999Z']);
  add(['after', 'ana', 'S2', null, 'photo', null, '2026-12-14T22:53:00.000Z']);
  add(['paid', 'rui', 'S2', 'PTX1', 'photo', null, '2026-12-14T15:00:00.000Z']);
  await awardApproval(db, 'paid', new Date('2026-12-14T15:00:00.000Z'));
  const had = rows();
  db.sql.exec(SQL);
  assert.deepEqual(rows(), had);
});

test('the backfill scans neither photos nor points', () => {
  const { db } = setup();
  const plan = db.sql.prepare(`EXPLAIN QUERY PLAN ${SQL}`).all().map((r) => String(r.detail));
  assert.deepEqual(plan.filter((d) => /^SCAN (photos|ph|pt|points)\b/.test(d)), [], plan.join('\n'));
});

test('0046: approved photos already given go from 1 to 2, the rest stays', () => {
  const dir = join(import.meta.dirname, '..', 'migrations');
  const files = readdirSync(dir).filter((n) => n.endsWith('.sql')).sort();
  const run = (sql: DatabaseSync, f: string) => sql.exec(readFileSync(join(dir, f), 'utf8'));
  const sql = new DatabaseSync(':memory:');
  for (const f of files.filter((n) => n < '0046')) run(sql, f);
  sql.exec(`
    INSERT INTO stations (id, code, opc, lat, lon, status, updated_at) VALUES ('S1', 'S1', 'X', 38.7, -9.2, 'active', 'x');
    INSERT INTO users (id, osm_uid, osm_name, created_at, last_login_at) VALUES ('ana', 1, 'Ana', 'x', 'x');
    INSERT INTO photos (id, uploader_id, station_id, created_at, status) VALUES ('p', 'ana', 'S1', 'x', 'published');
    INSERT INTO points (id, user_id, photo_id, points, reason, month, created_at) VALUES
      (3, 'ana', 'p', 1, 'approved', '2026-12', 'a'), (4, 'ana', 'p', 3, 'first_photo', '2026-12', 'a'), (9, 'ana', 'p', 2, 'refresh', '2026-12', 'b');`);
  run(sql, '0046_answer_points.sql');
  assert.deepEqual(sql.prepare('SELECT id, points, reason, comment_id, created_at FROM points ORDER BY id').all().map((r) => ({ ...r })), [
    { id: 3, points: 2, reason: 'approved', comment_id: null, created_at: 'a' },
    { id: 4, points: 3, reason: 'first_photo', comment_id: null, created_at: 'a' },
    { id: 9, points: 2, reason: 'refresh', comment_id: null, created_at: 'b' },
  ]);
  assert.deepEqual(sql.prepare('PRAGMA foreign_key_check').all(), []);
  assert.throws(() => sql.exec(`INSERT INTO points (user_id, points, reason, month, created_at) VALUES ('ana', 1, 'answer', 'x', 'x')`), /CHECK/);
});
