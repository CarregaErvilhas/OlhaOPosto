// The D1 stand-in must report `changes` the way D1 does: with the rows the
// statement's triggers wrote. node:sqlite alone does not, and that hid a bug
// where every approval looked stale once the published-photo counter trigger
// shipped (migration 0039): no main photo, and «pending» to the sender.
import assert from 'node:assert/strict';
import test from 'node:test';
import { d1 } from './d1.ts';

test('d1 stand-in: changes include trigger writes, as on D1', async () => {
  const db = d1();
  db.sql.exec(`INSERT INTO stations (id, lat, lon, updated_at) VALUES ('EDP-LSB-00001', 38.7, -9.1, '2026-12-14T00:00:00Z')`);
  db.sql.exec(`INSERT INTO photos (id, station_id, status, created_at) VALUES ('chg-1', 'EDP-LSB-00001', 'pending', '2026-12-14T00:00:00Z')`);
  const run = await db.prepare(`UPDATE photos SET status = 'published' WHERE id = ? AND status = 'pending'`).bind('chg-1').run();
  assert.equal(run.meta.changes, 2);
  const [batched] = await db.batch([
    db.prepare(`UPDATE photos SET status = 'hidden' WHERE id = ? AND status = 'published'`).bind('chg-1'),
  ]) as { meta: { changes: number } }[];
  assert.equal(batched.meta.changes, 2);
  const none = await db.prepare(`UPDATE photos SET status = 'published' WHERE id = ? AND status = 'pending'`).bind('chg-1').run();
  assert.equal(none.meta.changes, 0);
});
