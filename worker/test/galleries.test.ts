// Galleries on Panoramax (src/galleries.ts) and photos moved between them
// (src/relocate.ts), on the real SQL with a fake Panoramax.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  GALLERY_GAP_M, GALLERY_STEP_M, ensureGallery, fileName, fullBytes, multipart, placeGallery, removeFromPanoramax, type GalleryEnv, type GalleryPhoto,
} from '../src/galleries.ts';
import { MERGE_SQL, mergeBinds } from '../src/merge.ts';
import { movePhoto, syncMoveTags } from '../src/move.ts';
import { approvePhoto } from '../src/moderation.ts';
import { sweepLarge } from '../src/photos.ts';
import { relocatePhotos } from '../src/relocate.ts';
import type { PublishEnv } from '../src/publish.ts';
import { distanceM } from '../src/types.ts';
import { d1 } from './d1.ts';
import { callList, fakePanoramax } from './pano.ts';
import {
  GALLERIES_SQL, LEGACY_SQL, insertGallery, photoInGallery, plan, waitForDeletes, type GalleryRow, type LegacyRow,
} from '../scripts/lib/galleries.ts';

const NOW = new Date('2026-12-01T12:00:00Z');
const MOD = { id: 'mod', name: 'Mo', role: 'moderator' } as const;
const P = '11111111-2222-3333-4444-555555555555';

test('placeGallery: its own point when free, else the first free one around it, north first', () => {
  const at = { lat: 38.5, lon: -9.25 };
  assert.deepEqual(placeGallery(at, []), at);
  assert.deepEqual(placeGallery(at, [{ lat: 38.5001, lon: -9.25 }]), at);   // 11 m away: free
  const north = placeGallery(at, [at]);
  assert.ok(north.lat > at.lat && north.lon === at.lon);
  assert.ok(Math.abs(distanceM(at.lat, at.lon, north.lat, north.lon) - GALLERY_STEP_M) < 0.1);
  // North taken too: the next one, clockwise.
  const ne = placeGallery(at, [at, north]);
  assert.ok(ne.lat > at.lat && ne.lon > at.lon);
  for (const p of [north, ne]) assert.ok(distanceM(at.lat, at.lon, p.lat, p.lon) >= GALLERY_GAP_M);
  // The same neighbours, the same point.
  assert.deepEqual(placeGallery(at, [at, north]), ne);
});

test('fileName: the gallery shows station photos, then sockets, then plates; overview, entrance, signs', () => {
  const p = (o: Partial<GalleryPhoto>): GalleryPhoto => ({ id: 'x', station_id: 'S', credit: null, taken_at: null, created_at: 'x', ...o });
  assert.equal(fileName(p({})), '1-x.jpg');
  assert.equal(fileName(p({ evse_compact: 'PT1' })), '2-x.jpg');
  assert.equal(fileName(p({ kind: 'plate' })), '3-x.jpg');
  assert.equal(fileName(p({ location_id: 'HUB-w1', part: 'overview' })), '1-x.jpg');
  assert.equal(fileName(p({ location_id: 'HUB-w1', part: 'signs' })), '3-x.jpg');
});

// A hub with two stations at the same point. A published photo of the first
// station, in that station's gallery (set-g1).
function world(opts: { large?: boolean } = {}) {
  const db = d1();
  db.sql.exec(`
    INSERT INTO locations (id, level, name, lat, lon, status, updated_at) VALUES ('HUB-w1', 'hub', 'Centro', 38.5, -9.25, 'active', 'x');
    INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, location_id, updated_at) VALUES
      ('EZC-AMD-00051', 'AMD-00051', 'EZC3', 'EZ', 'Posto', 38.5, -9.25, 'active', 'HUB-w1', 'x'),
      ('EZC-AMD-00052', 'AMD-00052', 'EZC3', 'EZ', 'Posto 2', 38.5, -9.25, 'active', 'HUB-w1', 'x');
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('mod', 1, 'Mo', 'moderator', 'x', 'x'), ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO galleries (kind, ref, upload_set, lat, lon, created_at) VALUES ('station', 'EZC-AMD-00051', 'set-g1', 38.5, -9.25, 'x');
    INSERT INTO photos (id, station_id, uploader_id, credit, status, created_at, approved_at, panoramax_set, panoramax_id) VALUES
      ('${P}', 'EZC-AMD-00051', 'ana', 'Ana', 'published', '2026-11-01T10:00:00Z', '2026-11-01T11:00:00Z', 'set-g1', 'pic-old');`);
  // It has a file larger than 2048 px, by now only on Panoramax.
  if (opts.large) db.sql.exec(`UPDATE photos SET large_sha256 = 'x'`);
  const pano = fakePanoramax();
  pano.sets.set('set-g1', { title: 'g1', visibility: 'anyone', files: ['pic-old'], completed: 1, deleted: false });
  pano.pictures.set('pic-old', { id: 'pic-old', set: 'set-g1', name: `1-${P}.jpg`, lat: 38.5, lon: -9.25, takenAt: '', semantics: [], visibility: null, bytes: 'old' });
  const staging = new Map<string, Uint8Array>([[`${P}/full.jpg`, new Uint8Array([9, 9])]]);
  const env = {
    DB: db, PANORAMAX_TOKEN: 'token', PANORAMAX_URL: 'https://pano.test',
    PICTURES: { async head() { return null; }, async put() {}, async delete() {} },
    STAGING: {
      async get(k: string) { const b = staging.get(k); return b ? { arrayBuffer: async () => b.buffer } : null; },
      async put(k: string, v: Uint8Array) { staging.set(k, v); },
    },
  } as unknown as PublishEnv & GalleryEnv;
  const row = () => ({ ...db.sql.prepare('SELECT station_id, location_id, status, panoramax_set, panoramax_id FROM photos WHERE id = ?').get(P) }) as
    Record<string, unknown>;
  return { db, env, pano, staging, row };
}

test('ensureGallery: two approvals racing make one gallery; the loser deletes its own set', async () => {
  const w = world();
  // The other approval writes its row between this one's read and its insert.
  const create = w.pano.fetch;
  w.pano.other = () => null;
  const racing = async (url: string, init?: RequestInit) => {
    const r = await create(url, init);
    if (init?.method === 'POST' && url.endsWith('/api/upload_sets')) {
      w.db.sql.exec(`INSERT INTO galleries (kind, ref, upload_set, lat, lon, created_at) VALUES ('station', 'EZC-AMD-00052', 'set-won', 38.5, -9.25001, 'x')`);
    }
    return r;
  };
  const g = await ensureGallery(w.env, racing, { kind: 'station', ref: 'EZC-AMD-00052' }, NOW);
  assert.equal(g.upload_set, 'set-won');
  assert.deepEqual(callList(w.pano), ['POST /api/upload_sets', 'DELETE /api/upload_sets/set-1']);
  // The second station is at the very point of the first's gallery: its own
  // goes 3 m north.
  const fresh = world();
  const h = await ensureGallery(fresh.env, fresh.pano.fetch, { kind: 'station', ref: 'EZC-AMD-00052' }, NOW);
  assert.ok(h.lat > 38.5 && h.lon === -9.25);
  // And the hub's, with both taken, further round.
  const hub = await ensureGallery(fresh.env, fresh.pano.fetch, { kind: 'location', ref: 'HUB-w1' }, NOW);
  assert.ok(hub.lon > -9.25);
});

test('relocatePhotos: a photo moved to another station of the hub goes into that station\'s gallery', async () => {
  const w = world();
  const r = await movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, w.pano.fetch, NOW);
  assert.ok('ok' in r);
  w.pano.calls.length = 0;
  assert.equal(await relocatePhotos(w.env, w.pano.fetch, NOW), 1);
  assert.deepEqual(callList(w.pano), [
    'GET /api/users/me/reports',
    'GET /api/users/me/reports',   // again, just before the delete
    'GET /api/pictures/pic-old', 'DELETE /api/collections/seq-set-g1/items/pic-old',
    'POST /api/upload_sets', 'POST /api/upload_sets/set-1/files', 'POST /api/upload_sets/set-1/complete',
  ]);
  assert.deepEqual(w.row(), { station_id: 'EZC-AMD-00052', location_id: null, status: 'published', panoramax_set: 'set-1', panoramax_id: [...w.pano.pictures.values()].find((x) => x.set === 'set-1')!.id });
  const pic = w.pano.pictures.get(w.row().panoramax_id as string)!;
  assert.ok(pic.semantics.some((t) => t.key === 'OlhaOPosto|site' && t.value === 'EZC-AMD-00052'));
  assert.ok(!w.pano.pictures.has('pic-old'));
  // Its move needs no more tags.
  const pending = w.db.sql.prepare('SELECT COUNT(*) AS n FROM photo_moves WHERE tags_synced_at IS NULL').get() as { n: number };
  assert.equal(pending.n, 0);
  // Nothing left: the next run calls nothing.
  w.pano.calls.length = 0;
  assert.equal(await relocatePhotos(w.env, w.pano.fetch, NOW), 0);
  assert.deepEqual(w.pano.calls, []);
});

test('relocatePhotos: to «Local» goes into the hub\'s gallery; never a reported photo, nor one sent before the galleries', async () => {
  const w = world();
  await movePhoto(w.env, MOD, P, { category: 'local' }, w.pano.fetch, NOW);
  w.pano.reports = [{ picture_id: 'pic-old', status: 'open', issue: 'other' }];
  assert.equal(await relocatePhotos(w.env, w.pano.fetch, NOW), 0);
  assert.equal(w.row().panoramax_id, 'pic-old');
  w.pano.reports = [];
  assert.equal(await relocatePhotos(w.env, w.pano.fetch, NOW), 1);
  const g = w.db.sql.prepare(`SELECT upload_set FROM galleries WHERE kind = 'location' AND ref = 'HUB-w1'`).get() as { upload_set: string };
  assert.equal(w.row().panoramax_set, g.upload_set);
  assert.equal(w.pano.pictures.get(w.row().panoramax_id as string)!.name, `1-${P}.jpg`);
  // A photo in a one-photo set of its own is for scripts/galleries.ts.
  const x = world();
  x.db.sql.exec(`UPDATE photos SET panoramax_set = 'own-set'`);
  await movePhoto(x.env, MOD, P, { category: 'local' }, x.pano.fetch, NOW);
  x.pano.calls.length = 0;
  assert.equal(await relocatePhotos(x.env, x.pano.fetch, NOW), 0);
  assert.deepEqual(x.pano.calls, []);
});

test('relocatePhotos: a photo hidden while it moves stays hidden, and its new picture goes', async () => {
  const w = world();
  await movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, w.pano.fetch, NOW);
  const send = w.pano.fetch;
  const hiding = async (url: string, init?: RequestInit) => {
    if (url.endsWith('/complete')) w.db.sql.exec(`UPDATE photos SET status = 'hidden'`);
    return send(url, init);
  };
  assert.equal(await relocatePhotos(w.env, hiding, NOW), 0);
  assert.deepEqual(w.row(), { station_id: 'EZC-AMD-00052', location_id: null, status: 'hidden', panoramax_set: 'set-g1', panoramax_id: 'pic-old' });
  assert.equal(w.pano.pictures.size, 0);
});

test('a merge takes the gallery to the NAP station when it has none; a redrawn location too', async () => {
  const db = d1();
  db.sql.exec(`
    INSERT INTO galleries (kind, ref, upload_set, lat, lon, created_at) VALUES
      ('station', 'OSM-w1', 'a', 1, 1, 'x'), ('station', 'OSM-w2', 'b', 2, 2, 'x'), ('station', 'NAP-2', 'c', 2, 2, 'x');`);
  for (const [from, to] of [['OSM-w1', 'NAP-1'], ['OSM-w2', 'NAP-2']]) {
    const sql = MERGE_SQL.find((q) => q.includes('UPDATE galleries'))!;
    db.prepare(sql).bind(...mergeBinds(sql, [from, to, null, 'x'])).run();
  }
  const refs = db.sql.prepare(`SELECT ref, upload_set FROM galleries ORDER BY ref`).all().map((r) => ({ ...r }));
  assert.deepEqual(refs, [
    { ref: 'NAP-1', upload_set: 'a' }, { ref: 'NAP-2', upload_set: 'c' }, { ref: 'OSM-w2', upload_set: 'b' },
  ]);
});

// --- scripts/galleries.ts: the photos sent before the galleries ---

test('migration: the legacy photos, their galleries planned, hidden ones left alone', async () => {
  const db = d1();
  db.sql.exec(`
    INSERT INTO locations (id, level, name, lat, lon, status, updated_at) VALUES ('HUB-w1', 'hub', 'Centro', 38.5, -9.25, 'active', 'x');
    INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, location_id, updated_at) VALUES
      ('S1', 'A', 'EZC3', 'EZ', 'Posto', 38.5, -9.25, 'active', 'HUB-w1', 'x'),
      ('S2', 'B', 'EZC3', 'EZ', 'Outro', 38.6, -9.3, 'active', NULL, 'x');
    INSERT INTO evses (station_id, point_id, evse_id, evse_compact, dc, updated_at) VALUES ('S1', 'A-1', 'PT*EZC*E*A*1', 'PTEZCEA1', 0, 'x');
    INSERT INTO galleries (kind, ref, upload_set, lat, lon, created_at) VALUES ('station', 'S2', 'gal-s2', 38.6, -9.3, 'x');
    INSERT INTO photos (id, station_id, evse_compact, location_id, part, credit, status, created_at, approved_at, panoramax_set, panoramax_id) VALUES
      ('a', 'S1', 'PTEZCEA1', NULL, NULL, 'Ana', 'published', 'x', '1', 'own-a', 'pa'),
      ('b', 'S1', NULL, 'HUB-w1', 'overview', 'Ana', 'published', 'x', '2', 'own-b', 'pb'),
      ('c', 'S2', NULL, NULL, NULL, 'Ana', 'published', 'x', '3', 'own-c', 'pc'),
      ('d', 'S1', NULL, NULL, NULL, 'Ana', 'hidden', 'x', '4', 'own-d', 'pd'),
      ('e', 'S2', NULL, NULL, NULL, 'Ana', 'published', 'x', '5', 'gal-s2', 'pe'),
      ('f', 'S1', NULL, NULL, NULL, 'Ana', 'pending', 'x', NULL, 'own-f', 'pf');`);
  const rows = db.sql.prepare(LEGACY_SQL).all() as unknown as LegacyRow[];
  // Already in a gallery (e) and still pending (f, approval moves it): not here.
  assert.deepEqual(rows.map((r) => r.id), ['a', 'b', 'c', 'd']);
  assert.equal(rows[0].evse_id, 'PT*EZC*E*A*1');
  assert.deepEqual([rows[1].lat, rows[1].lon], [38.5, -9.25]);   // the hub's position
  const p = plan(rows, db.sql.prepare(GALLERIES_SQL).all() as unknown as GalleryRow[]);
  assert.deepEqual(p.moves.map((m) => [m.photo.id, `${m.key.kind}:${m.key.ref}`]), [['a', 'station:S1'], ['b', 'location:HUB-w1'], ['c', 'station:S2']]);
  assert.deepEqual(p.hidden.map((r) => r.id), ['d']);
  // S1 and the hub share a point: the hub's gallery goes 3 m north.
  assert.deepEqual(p.create.map((g) => `${g.key.kind}:${g.key.ref}`), ['station:S1', 'location:HUB-w1']);
  assert.deepEqual([p.create[0].lat, p.create[0].lon], [38.5, -9.25]);
  assert.ok(p.create[1].lat > 38.5);
  // The SQL it writes runs, and a second run finds nothing left of a.
  db.sql.exec([insertGallery(p.create[0], 'gal-s1', 'now'), photoInGallery('a', 'pa', 'gal-s1'), photoInGallery('b', 'other', 'gal-x')].join('\n'));
  assert.deepEqual((db.sql.prepare(LEGACY_SQL).all() as { id: string }[]).map((r) => r.id), ['b', 'c', 'd']);
});

test('migration: waits for Panoramax\'s delete jobs before sending the same ids again', async () => {
  const stats = [
    { jobs_groups: [{ task: 'delete', nb_jobs: 2, nb_errors: 0 }, { task: 'prepare', nb_jobs: 5, nb_errors: 0 }] },
    { jobs_groups: [{ task: 'prepare', nb_jobs: 5, nb_errors: 0 }] },
  ];
  const asked: string[] = [];
  const fetcher = async (url: string) => { asked.push(url); return Response.json(stats.shift() ?? { jobs_groups: [] }); };
  await waitForDeletes({ DB: null, PANORAMAX_URL: 'https://pano.test' }, fetcher, { sleep: async () => {} });
  assert.deepEqual(asked, ['https://pano.test/api/jobs/stats', 'https://pano.test/api/jobs/stats']);
  const stuck = async () => Response.json({ jobs_groups: [{ task: 'delete', nb_jobs: 1 }] });
  await assert.rejects(waitForDeletes({ DB: null }, stuck, { timeoutMs: 0, sleep: async () => {} }), /delete jobs/);
});

test('relocatePhotos: older reported photos do not hold back the ones after them', async () => {
  const w = world();
  await movePhoto(w.env, MOD, P, { category: 'local' }, w.pano.fetch, NOW);
  // Two photos approved before it, also in the wrong gallery, both reported.
  w.db.sql.exec(`
    INSERT INTO photos (id, station_id, location_id, part, uploader_id, credit, status, created_at, approved_at, panoramax_set, panoramax_id) VALUES
      ('r1', 'EZC-AMD-00051', 'HUB-w1', 'overview', 'ana', 'Ana', 'published', '2026-10-01T10:00:00Z', '2026-10-01T11:00:00Z', 'set-g1', 'pic-r1'),
      ('r2', 'EZC-AMD-00051', 'HUB-w1', 'overview', 'ana', 'Ana', 'published', '2026-10-01T10:00:00Z', '2026-10-01T12:00:00Z', 'set-g1', 'pic-r2');`);
  w.pano.reports = [{ picture_id: 'pic-r1', status: 'open', issue: 'other' }, { picture_id: 'PIC-R2', status: 'open', issue: 'other' }];
  assert.equal(await relocatePhotos(w.env, w.pano.fetch, NOW), 1);
  assert.notEqual(w.row().panoramax_id, 'pic-old');
  const left = w.db.sql.prepare(`SELECT panoramax_id FROM photos WHERE id IN ('r1', 'r2') ORDER BY id`).all().map((r) => r.panoramax_id);
  assert.deepEqual(left, ['pic-r1', 'pic-r2']);
});

test('relocatePhotos: a photo hidden while it moves, whose new picture Panoramax keeps, gets that picture hidden', async () => {
  const w = world();
  await movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, w.pano.fetch, NOW);
  const send = w.pano.fetch;
  const hiding = async (url: string, init?: RequestInit) => {
    if (url.endsWith('/complete')) w.db.sql.exec(`UPDATE photos SET status = 'hidden'`);
    return send(url, init);
  };
  w.pano.fail = (method, path) => (method === 'DELETE' && !path.endsWith('/pic-old') ? 500 : null);
  assert.equal(await relocatePhotos(w.env, hiding, NOW), 0);
  assert.deepEqual(w.row(), { station_id: 'EZC-AMD-00052', location_id: null, status: 'hidden', panoramax_set: 'set-1', panoramax_id: [...w.pano.pictures.values()].find((x) => x.set === 'set-1')!.id });
  assert.equal(w.pano.pictures.get(w.row().panoramax_id as string)!.visibility, 'owner-only');
});

test('relocatePhotos: a move made while the photo is sent again keeps its tag swap for later', async () => {
  const w = world();
  await movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, w.pano.fetch, NOW);
  const send = w.pano.fetch;
  const moving = async (url: string, init?: RequestInit) => {
    if (url.endsWith('/complete')) {
      w.db.sql.exec(`INSERT INTO photo_moves (photo_id, from_category, from_station, to_category, to_station, moved_by, moved_at)
                     VALUES ('${P}', 'posto', 'EZC-AMD-00052', 'tomada', 'EZC-AMD-00052', 'mod', 'later')`);
    }
    return send(url, init);
  };
  assert.equal(await relocatePhotos(w.env, moving, NOW), 1);
  const moves = w.db.sql.prepare('SELECT moved_at, tags_synced_at IS NOT NULL AS synced FROM photo_moves ORDER BY id').all().map((r) => [r.moved_at, r.synced]);
  assert.deepEqual(moves, [[NOW.toISOString(), 1], ['later', 0]]);
});

test('a picture a failed approval left stays findable after the pending photo moves: a rejection or approval clears it', async () => {
  const pending = () => {
    const w = world();
    // Pending, not on Panoramax by its row; but a failed approval left its
    // picture in the station's gallery, filed as a station photo.
    w.db.sql.exec(`UPDATE photos SET status = 'pending', panoramax_set = NULL, panoramax_id = NULL`);
    return w;
  };
  // The move itself does not touch Panoramax.
  const w = pending();
  w.pano.calls.length = 0;
  const r = await movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, w.pano.fetch, NOW);
  assert.ok('ok' in r);
  assert.deepEqual(callList(w.pano), []);
  // Rejected later: its old gallery is looked at too, from the move.
  const row = w.db.sql.prepare('SELECT * FROM photos').get() as unknown as Parameters<typeof removeFromPanoramax>[2];
  assert.equal(await removeFromPanoramax(w.env, w.pano.fetch, { ...row, status: 'pending' }), true);
  assert.ok(!w.pano.pictures.has('pic-old'));
  // A category change inside one gallery: found by the end of its file name.
  const x = pending();
  await movePhoto(x.env, MOD, P, { category: 'chapa' }, x.pano.fetch, NOW);
  const xrow = x.db.sql.prepare('SELECT * FROM photos').get() as unknown as Parameters<typeof removeFromPanoramax>[2];
  assert.equal(await removeFromPanoramax(x.env, x.pano.fetch, { ...xrow, status: 'pending' }), true);
  assert.ok(!x.pano.pictures.has('pic-old'));
  // Panoramax cannot say: the rejection waits.
  const y = pending();
  y.pano.fail = (method, path) => (method === 'GET' && path.endsWith('/files') ? 500 : null);
  const yrow = y.db.sql.prepare('SELECT * FROM photos').get() as unknown as Parameters<typeof removeFromPanoramax>[2];
  assert.equal(await removeFromPanoramax(y.env, y.pano.fetch, { ...yrow, status: 'pending' }), false);
  // An answer without the list (or not JSON at all) is no answer either.
  for (const body of ['{}', 'not json']) {
    const z = pending();
    const real = z.pano.fetch;
    const odd = async (url: string, init?: RequestInit) =>
      (url.endsWith('/files') && (init?.method ?? 'GET') === 'GET' ? new Response(body) : real(url, init));
    const zrow = z.db.sql.prepare('SELECT * FROM photos').get() as unknown as Parameters<typeof removeFromPanoramax>[2];
    assert.equal(await removeFromPanoramax(z.env, odd, { ...zrow, status: 'pending' }), false, body);
    assert.ok(z.pano.pictures.has('pic-old'), body);
  }
});

test('relocatePhotos: a full page of reports may leave some out, so nothing moves', async () => {
  const w = world();
  await movePhoto(w.env, MOD, P, { category: 'local' }, w.pano.fetch, NOW);
  w.pano.reports = Array.from({ length: 100 }, (_, i) => ({ picture_id: `other-${i}`, status: 'open', issue: 'other' }));
  assert.equal(await relocatePhotos(w.env, w.pano.fetch, NOW), 0);
  assert.equal(w.row().panoramax_id, 'pic-old');
  w.pano.reports.pop();
  assert.equal(await relocatePhotos(w.env, w.pano.fetch, NOW), 1);
});

test('approving a pending photo that was moved clears what a failed approval left in its old gallery', async () => {
  const w = world();
  w.db.sql.exec(`UPDATE photos SET status = 'pending', panoramax_set = NULL, panoramax_id = NULL`);
  // The very file of the photo: Panoramax would refuse it in a second gallery.
  w.pano.pictures.get('pic-old')!.bytes = '9,9';
  await movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, w.pano.fetch, NOW);
  const res = await approvePhoto(w.env as never, w.pano.fetch, P, 'mod', NOW);
  assert.ok(['approve', 'main', 'publish'].includes(res));
  const row = w.row();
  assert.equal(row.status, 'published');
  assert.notEqual(row.panoramax_id, 'pic-old');
  assert.ok(w.pano.pictures.has(row.panoramax_id as string));
  assert.ok(!w.pano.pictures.has('pic-old'));
});

test('relocatePhotos: a copy that cannot be put in staging leaves the old picture alone', async () => {
  const w = world();
  await movePhoto(w.env, MOD, P, { category: 'local' }, w.pano.fetch, NOW);
  w.staging.clear();
  (w.env.STAGING as { put: unknown }).put = async () => { throw new Error('R2 down'); };
  w.pano.hd = () => new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0, 3, 1, 0xff, 0xda, 0, 2, 0xff, 0xd9]);
  assert.equal(await relocatePhotos(w.env, w.pano.fetch, NOW), 0);
  assert.ok(w.pano.pictures.has('pic-old'));
  assert.equal(w.row().panoramax_id, 'pic-old');
});

test('relocatePhotos: a move whose tags went to the old picture during the upload is tagged again on the new one', async () => {
  const w = world();
  await movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, w.pano.fetch, NOW);
  const send = w.pano.fetch;
  let moved = false;
  const moving = async (url: string, init?: RequestInit) => {
    if (!moved && url.endsWith('/complete')) {
      moved = true;
      // The moderator moves it again: its tags go at once to the old
      // picture, already deleted (404, which counts as done).
      await movePhoto(w.env, MOD, P, { category: 'chapa' }, send, NOW);
    }
    return send(url, init);
  };
  assert.equal(await relocatePhotos(w.env, moving, NOW), 1);
  const later = w.db.sql.prepare(`SELECT tags_synced_at FROM photo_moves WHERE to_category = 'chapa'`).get() as { tags_synced_at: string | null };
  assert.equal(later.tags_synced_at, null);
});

test('an approval whose photo moves while it uploads does not publish there, and takes its picture out', async () => {
  const w = world();
  w.db.sql.exec(`UPDATE photos SET status = 'pending', panoramax_set = NULL, panoramax_id = NULL`);
  w.pano.pictures.delete('pic-old');
  const send = w.pano.fetch;
  let moved = false;
  const moving = async (url: string, init?: RequestInit) => {
    if (!moved && url.endsWith('/complete')) {
      moved = true;
      await movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, send, NOW);
    }
    return send(url, init);
  };
  assert.equal(await approvePhoto(w.env as never, moving, P, 'mod', NOW), 'stale');
  const row = w.row();
  assert.equal(row.status, 'pending');
  assert.equal(row.station_id, 'EZC-AMD-00052');
  assert.equal(w.pano.pictures.size, 0);
  // Approved again where it is now: into that station's gallery.
  assert.ok(['approve', 'main', 'publish'].includes(await approvePhoto(w.env as never, w.pano.fetch, P, 'mod', NOW)));
  assert.equal(w.row().status, 'published');
});

test('an approval whose station is rejected while it uploads does not publish there, and takes its picture out', async () => {
  const w = world();
  w.db.sql.exec(`UPDATE photos SET status = 'pending', panoramax_set = NULL, panoramax_id = NULL`);
  w.pano.pictures.delete('pic-old');
  const send = w.pano.fetch;
  let rejected = false;
  const rejecting = async (url: string, init?: RequestInit) => {
    if (!rejected && url.endsWith('/complete')) {
      rejected = true;
      // The other moderator's rejection lands between the read and the write.
      w.db.sql.exec(`UPDATE stations SET status = 'rejected' WHERE id = 'EZC-AMD-00051'`);
    }
    return send(url, init);
  };
  assert.equal(await approvePhoto(w.env as never, rejecting, P, 'mod', NOW), 'stale');
  const row = w.row();
  assert.equal(row.status, 'pending');
  assert.equal(w.pano.pictures.size, 0);
});

test('an approval on a station already rejected never contacts Panoramax', async () => {
  const w = world();
  w.db.sql.exec(`UPDATE photos SET status = 'pending', panoramax_set = NULL, panoramax_id = NULL;
    UPDATE stations SET status = 'rejected'`);
  w.pano.calls.length = 0;
  assert.equal(await approvePhoto(w.env as never, w.pano.fetch, P, 'mod', NOW), 'stale');
  assert.deepEqual(callList(w.pano), []);
});

test('syncMoveTags: a move tagged on a picture relocation replaced meanwhile stays pending', async () => {
  const w = world();
  w.db.sql.exec(`INSERT INTO photo_moves (photo_id, from_category, from_station, to_category, to_station, moved_by, moved_at)
                 VALUES ('${P}', 'posto', 'EZC-AMD-00051', 'chapa', 'EZC-AMD-00051', 'mod', 'x')`);
  // The PATCH to the old picture answers 404 after relocation wrote the new one.
  const slow = async (url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH' && url.endsWith('/pic-old')) {
      w.db.sql.exec(`UPDATE photos SET panoramax_id = 'pic-new'`);
      return new Response('{}', { status: 404 });
    }
    return w.pano.fetch(url, init);
  };
  assert.equal(await syncMoveTags(w.env, slow), 0);
  const m = w.db.sql.prepare('SELECT tags_synced_at FROM photo_moves').get() as { tags_synced_at: string | null };
  assert.equal(m.tags_synced_at, null);
  // The next run tags the new picture, and only then the move is done.
  w.pano.pictures.set('pic-new', { id: 'pic-new', set: 'set-g1', name: `1-${P}.jpg`, lat: 0, lon: 0, takenAt: '', semantics: [], visibility: null, bytes: 'n' });
  assert.equal(await syncMoveTags(w.env, w.pano.fetch), 1);
  assert.ok(w.pano.pictures.get('pic-new')!.semantics.some((t) => t.key === 'OlhaOPosto|kind' && t.value === 'plate'));
  const after = w.db.sql.prepare('SELECT tags_synced_at FROM photo_moves').get() as { tags_synced_at: string | null };
  assert.notEqual(after.tags_synced_at, null);
});

test('removing a photo sent before the galleries also deletes its picture where the migration left it, hidden', async () => {
  const w = world();
  // The migration sent it into the gallery under its old id, then stopped
  // before writing the row: the row still names its own set.
  w.db.sql.exec(`UPDATE photos SET status = 'hidden', panoramax_set = 'own-set'`);
  w.pano.sets.set('own-set', { title: 'own', visibility: 'anyone', files: [], completed: 1, deleted: false });
  w.pano.pictures.get('pic-old')!.visibility = 'owner-only';
  const row = w.db.sql.prepare('SELECT * FROM photos').get() as unknown as Parameters<typeof removeFromPanoramax>[2];
  assert.equal(await removeFromPanoramax(w.env, w.pano.fetch, row), true);
  assert.ok(!w.pano.pictures.has('pic-old'));
});

test('movePhoto: the same move sent twice at once moves once and writes one history row', async () => {
  const w = world();
  const [a, b] = await Promise.all([0, 1].map(() => movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, w.pano.fetch, NOW)));
  assert.equal([a, b].filter((r) => 'ok' in r).length, 1);
  assert.equal((w.db.sql.prepare('SELECT COUNT(*) AS n FROM photo_moves WHERE photo_id = ?').get(P) as { n: number }).n, 1);
});

test('relocatePhotos: a report filed after the first read keeps the picture where it is', async () => {
  const w = world();
  await movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, w.pano.fetch, NOW);
  let reads = 0;
  const fetcher = (async (url: string, init?: RequestInit) => {
    if (String(url).includes('/api/users/me/reports') && ++reads === 2) {
      w.pano.reports = [{ picture_id: 'pic-old', status: 'open', issue: 'other' }];
    }
    return w.pano.fetch(url, init);
  }) as typeof w.pano.fetch;
  w.pano.calls.length = 0;
  assert.equal(await relocatePhotos(w.env, fetcher, NOW), 0);
  assert.ok(!callList(w.pano).some((c) => c.startsWith('DELETE')));
});

test('relocatePhotos: bumps export_gen atomically and purges affected page memos', async () => {
  const w = world();
  await movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, w.pano.fetch, NOW);
  const genBefore = Number((w.db.sql.prepare(`SELECT value FROM import_state WHERE key = 'export_gen'`).get() as { value: string }).value);
  const purged: string[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    if (String(url).includes('/purge_cache')) {
      purged.push(...(JSON.parse(String(init!.body)).files as string[]));
      return new Response('{}');
    }
    return w.pano.fetch(url, init);
  }) as typeof w.pano.fetch;
  const env = { ...w.env, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 't' };
  assert.equal(await relocatePhotos(env, fetcher, NOW), 1);
  const genAfter = Number((w.db.sql.prepare(`SELECT value FROM import_state WHERE key = 'export_gen'`).get() as { value: string }).value);
  assert.equal(genAfter, genBefore + 1);
  assert.ok(purged.some((u) => u.endsWith(`/__memo/credit%2F${P}`)), purged.join(', '));
  assert.ok(purged.some((u) => u.endsWith('/__memo/station%2FEZC-AMD-00052')), purged.join(', '));
});

// A clean JPEG this wide, as far as jpegSize and isCleanJpeg read it.
const sized = (width: number) => new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0x04, 0, width >> 8, width & 0xff, 1, 1, 0x11, 0, 0xff, 0xda, 0, 2, 0xff, 0xd9,
]);

test('relocatePhotos: the 4096 px file only Panoramax still has comes back before the old picture goes', async () => {
  const w = world({ large: true });
  w.pano.hd = (id) => (id === 'pic-old' ? sized(4096) : null);
  await movePhoto(w.env, MOD, P, { category: 'local' }, w.pano.fetch, NOW);
  // Panoramax fails right after the old picture is deleted: ours is the only copy.
  w.pano.fail = (method, path) => (method === 'POST' && path.endsWith('/files') ? 500 : null);
  assert.equal(await relocatePhotos(w.env, w.pano.fetch, NOW), 0);
  assert.ok(!w.pano.pictures.has('pic-old'));
  assert.deepEqual(w.staging.get(`large/${P}.jpg`), sized(4096));
  // The next run sends that one.
  w.pano.fail = () => null;
  w.pano.hd = () => null;
  assert.equal(await relocatePhotos(w.env, w.pano.fetch, NOW), 1);
  assert.equal(w.pano.pictures.get(w.row().panoramax_id as string)?.bytes, [...sized(4096)].join(','));
});

test('relocatePhotos: a move that failed halfway and was then undone keeps the 4096 px copy, and the photo goes back in', async () => {
  const w = world({ large: true });
  w.pano.hd = (id) => (id === 'pic-old' ? sized(4096) : null);
  await movePhoto(w.env, MOD, P, { category: 'local' }, w.pano.fetch, NOW);
  w.pano.fail = (method, path) => (method === 'POST' && path.endsWith('/files') ? 500 : null);
  assert.equal(await relocatePhotos(w.env, w.pano.fetch, NOW), 0);
  w.pano.fail = () => null;
  w.pano.hd = () => null;
  // Back where it was: its row names the right gallery, and a picture that is gone.
  await movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00051' }, w.pano.fetch, NOW);
  assert.equal(w.row().panoramax_id, 'pic-old');
  const bucket = Object.assign(w.env.STAGING as object, {
    async list() { return { objects: [...w.staging.keys()].filter((k) => k.startsWith('large/')).map((key) => ({ key, uploaded: NOW })), truncated: false }; },
    async delete(keys: string[]) { for (const k of keys) w.staging.delete(k); },
  });
  const sweep = () => sweepLarge({ ...w.env, STAGING: bucket } as never, w.pano.fetch, new Date(NOW.getTime() + 7 * 3600_000));
  assert.equal(await sweep(), 0);
  assert.ok(w.staging.has(`large/${P}.jpg`));
  assert.equal(await relocatePhotos(w.env, w.pano.fetch, NOW), 1);
  assert.equal(w.pano.pictures.get(w.row().panoramax_id as string)?.bytes, [...sized(4096)].join(','));
  assert.equal(w.row().panoramax_set, 'set-g1');
  // Done: nothing more to send, and now the copy can go.
  assert.equal(await relocatePhotos(w.env, w.pano.fetch, NOW), 0);
  assert.equal(await sweep(), 1);
});

test('relocatePhotos: without an answer about the 4096 px file, nothing is deleted nor sent smaller', async () => {
  const w = world({ large: true });
  await movePhoto(w.env, MOD, P, { category: 'local' }, w.pano.fetch, NOW);
  w.pano.fail = (_, path) => (path.endsWith('/hd.jpg') ? 502 : null);
  assert.equal(await relocatePhotos(w.env, w.pano.fetch, NOW), 0);
  assert.equal(w.row().panoramax_id, 'pic-old');
  assert.ok(w.pano.pictures.has('pic-old'));
  // Nor when it cannot be put back in staging.
  w.pano.fail = () => null;
  w.pano.hd = () => sized(4096);
  (w.env.STAGING as { put: unknown }).put = async () => { throw new Error('R2 down'); };
  assert.equal(await relocatePhotos(w.env, w.pano.fetch, NOW), 0);
  assert.ok(w.pano.pictures.has('pic-old'));
});

test('relocatePhotos: a photo removed while its larger file comes back leaves no copy for good', async () => {
  const w = world({ large: true });
  await movePhoto(w.env, MOD, P, { category: 'local' }, w.pano.fetch, NOW);
  w.pano.hd = () => {
    // The removal finishes, staging included, while the file downloads.
    w.db.sql.exec(`UPDATE photos SET status = 'removed'`);
    w.staging.clear();
    return sized(4096);
  };
  assert.equal(await relocatePhotos(w.env, w.pano.fetch, NOW), 0);
  assert.equal(w.pano.pictures.size, 0);
  assert.deepEqual([...w.staging.keys()], [`large/${P}.jpg`]);
  const bucket = Object.assign(w.env.STAGING as object, {
    async list() { return { objects: [{ key: `large/${P}.jpg`, uploaded: NOW }], truncated: false }; },
    async delete(keys: string[]) { for (const k of keys) w.staging.delete(k); },
  });
  assert.equal(await sweepLarge({ ...w.env, STAGING: bucket } as never, w.pano.fetch, new Date(NOW.getTime() + 7 * 3600_000)), 1);
  assert.equal(w.staging.size, 0);
});

test('relocatePhotos: a photo with no larger file moves even when Panoramax cannot serve the old one', async () => {
  const w = world();
  await movePhoto(w.env, MOD, P, { category: 'local' }, w.pano.fetch, NOW);
  w.pano.fail = (_, path) => (path.endsWith('/hd.jpg') ? 502 : null);
  assert.equal(await relocatePhotos(w.env, w.pano.fetch, NOW), 1);
  assert.equal(w.pano.pictures.get(w.row().panoramax_id as string)?.bytes, '9,9');
});

test('fullBytes: the larger file Panoramax has is never taken for the 2048 px one', async () => {
  const w = world();
  w.staging.clear();
  w.pano.hd = () => sized(4096);
  assert.equal(await fullBytes(w.env, w.pano.fetch, { id: P, panoramax_id: 'pic-old' }), null);
  assert.equal(w.staging.size, 0);
  w.pano.hd = () => sized(2048);
  assert.deepEqual(await fullBytes(w.env, w.pano.fetch, { id: P, panoramax_id: 'pic-old' }), sized(2048));
});

test('multipart: a form parser reads back the same names, bytes and types', async () => {
  const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => (i * 31) % 256);
  const { body, contentType } = multipart([
    { name: 'file', value: bytes, fileName: '1-x.jpg', type: 'image/jpeg' },
    { name: 'when', value: '2026-11-20T10:15:00Z' },
    { name: 'semantics', value: '[{"value":"João"}]', fileName: 'semantics.json', type: 'application/json' },
  ]);
  const form = await new Response(body, { headers: { 'content-type': contentType } }).formData();
  assert.deepEqual([...form.keys()], ['file', 'when', 'semantics']);
  const file = form.get('file') as File;
  assert.deepEqual([file.name, file.type], ['1-x.jpg', 'image/jpeg']);
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes);
  assert.equal(form.get('when'), '2026-11-20T10:15:00Z');
  const tags = form.get('semantics') as File;
  assert.match(tags.type, /^application\/json/);
  assert.equal(await tags.text(), '[{"value":"João"}]');
});
