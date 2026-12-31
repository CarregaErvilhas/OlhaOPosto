// src/move.ts: a moderator moves a photo to another category or target. The
// main photos it leaves go (R2, cache, «Sem foto principal»), a new target
// without one gets it, the move is written down, and Panoramax gets the new
// tags now or from the cron.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { tokenHash, type SessionUser } from '../src/auth.ts';
import { categoryOf, columnsFor, mainTargets } from '../src/categories.ts';
import worker from '../src/index.ts';
import { SITE_TAG } from '../src/construction.ts';
import { movePhoto, syncMoveTags, EVSE_TAG, KIND_TAG } from '../src/move.ts';
import { syncCredits } from '../src/credit.ts';
import type { PublishEnv } from '../src/publish.ts';
import { d1 } from './d1.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const NOW = new Date('2026-11-29T12:00:00Z');
const PHOTO = '11111111-2222-3333-4444-555555555555';
const PIC = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const S = 'EZC-AMD-00051';
const S2 = 'EZC-AMD-00052';
const FAR = 'EZC-PRT-00001';
const SOCKET1 = 'PTEZCEAMD000511';
const SOCKET2 = 'PTEZCEAMD000512';
const MOD: SessionUser = { id: 'mod', name: 'Mo', role: 'moderator' } as SessionUser;

function jpeg(width: number, height: number): Uint8Array {
  const seg = (m: number, p: number[]) => [0xff, m, (p.length + 2) >> 8, (p.length + 2) & 0xff, ...p];
  return Uint8Array.from([
    0xff, 0xd8,
    ...seg(0xe0, [74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...seg(0xdb, new Array(65).fill(1)),
    ...seg(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]),
    0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, 0x34, 0xff, 0xd9,
  ]);
}

// Two stations of one hub and one elsewhere. The photo is of the first
// socket and is the main photo of that socket and of its station.
async function world(opts: { status?: string; panoDown?: boolean } = {}) {
  const db = d1();
  db.sql.exec(`
    INSERT INTO locations (id, level, name, lat, lon, updated_at) VALUES ('HUB-w9', 'hub', 'Centro', 38.5, -9.25, 'x');
    INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, updated_at, location_id) VALUES
      ('${S}', 'AMD-00051', 'EZC3', 'EZ', 'Posto', 38.5, -9.25, 'active', 'x', 'HUB-w9'),
      ('${S2}', 'AMD-00052', 'EZC3', 'EZ', 'Posto 2', 38.5, -9.25, 'active', 'x', 'HUB-w9'),
      ('${FAR}', 'PRT-00001', 'EZC3', 'EZ', 'Longe', 41.1, -8.6, 'active', 'x', NULL);
    INSERT INTO evses (station_id, point_id, evse_id, evse_compact, dc, updated_at) VALUES
      ('${S}', 'AMD-00051-1', 'PT*EZC*E*AMD*00051*1', '${SOCKET1}', 0, 'x'),
      ('${S}', 'AMD-00051-2', 'PT*EZC*E*AMD*00051*2', '${SOCKET2}', 0, 'x'),
      ('${S2}', 'AMD-00052-1', 'PT*EZC*E*AMD*00052*1', 'PTEZCEAMD000521', 0, 'x');
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('mod', 1, 'Mo', 'moderator', 'x', 'x'), ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('${await tokenHash('t')}', 'mod', 'x', '2999-01-01');
    INSERT INTO photos (id, station_id, evse_compact, uploader_id, panoramax_set, panoramax_id, credit, status, created_at)
      VALUES ('${PHOTO}', '${S}', '${SOCKET1}', 'ana', 'set-1', '${PIC}', 'Ana', '${opts.status ?? 'published'}', 'x');
  `);
  if ((opts.status ?? 'published') === 'published') {
    db.sql.exec(`INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at) VALUES
      ('${SOCKET1}', '${S}', '${PHOTO}', 'x', 'x'), ('${S}', '${S}', '${PHOTO}', 'x', 'x');`);
  }
  const keys = (t: string) => [`${t}.jpg`, `${t}.thumb.jpg`, `${t}.full.jpg`];
  const r2 = new Set([...keys(SOCKET1), ...keys(S)]);
  const staging = new Map([[`${PHOTO}/main.jpg`, jpeg(1024, 768)], [`${PHOTO}/thumb.jpg`, jpeg(400, 300)]]);
  const pano: { down: boolean; patches: { action: string; key: string; value: string }[][] } = { down: !!opts.panoDown, patches: [] };
  const purged: string[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    if (url.includes('purge_cache')) {
      purged.push(...(JSON.parse(String(init?.body)) as { files: string[] }).files);
      return new Response('{}');
    }
    if (url.endsWith('/hd.jpg')) return new Response(jpeg(2048, 1536));
    if (init?.method === 'PATCH' && url === `https://pano.test/api/pictures/${PIC}`) {
      if (pano.down) return new Response('down', { status: 503 });
      pano.patches.push((JSON.parse(String(init.body)) as { semantics: never[] }).semantics);
      return Response.json({});
    }
    return new Response('{}');
  };
  const env = {
    DB: db, PANORAMAX_TOKEN: 'token', PANORAMAX_URL: 'https://pano.test', CF_ZONE_ID: 'zone', CF_CACHE_PURGE_TOKEN: 'purge',
    PICTURES: { async head() { return null; },
      async put(k: string) { r2.add(k); },
      async delete(ks: string[]) { for (const k of ks) r2.delete(k); },
    },
    STAGING: { async get(k: string) { const b = staging.get(k); return b ? { arrayBuffer: async () => b.buffer } : null; } },
  } as unknown as PublishEnv;
  const photo = () => ({ ...db.sql.prepare('SELECT station_id, evse_compact, kind FROM photos WHERE id = ?').get(PHOTO) });
  const live = () => (db.sql.prepare('SELECT target FROM selections WHERE photo_id = ? AND lost_at IS NULL ORDER BY target').all(PHOTO) as { target: string }[]).map((r) => r.target);
  const lostAt = (t: string) => (db.sql.prepare('SELECT lost_at FROM selections WHERE target = ?').get(t) as { lost_at: string | null } | undefined)?.lost_at;
  return { db, env, r2, pano, purged, fetcher, photo, live, lostAt, keys };
}

test('the category follows from kind and socket, and back', () => {
  assert.equal(categoryOf({ kind: 'plate', evse_compact: null }), 'chapa');
  assert.equal(categoryOf({ kind: 'photo', evse_compact: SOCKET1 }), 'tomada');
  assert.equal(categoryOf({ kind: null, evse_compact: null }), 'posto');
  assert.deepEqual(columnsFor('chapa', SOCKET1), { kind: 'plate', evse_compact: null, location_id: null, part: null });
  assert.deepEqual(columnsFor('tomada', SOCKET1), { kind: 'photo', evse_compact: SOCKET1, location_id: null, part: null });
  assert.deepEqual(columnsFor('local', SOCKET1, 'HUB-w9', 'signs'), { kind: 'photo', evse_compact: null, location_id: 'HUB-w9', part: 'signs' });
  assert.equal(categoryOf({ kind: 'photo', evse_compact: null, location_id: 'HUB-w9' }), 'local');
  assert.deepEqual(mainTargets({ kind: 'photo', location_id: 'HUB-w9', part: 'overview', station_id: S }), ['HUB-w9']);
  assert.deepEqual(mainTargets({ kind: 'photo', location_id: 'HUB-w9', part: 'entrance', station_id: S }), []);
  assert.deepEqual(mainTargets({ kind: 'photo', evse_compact: SOCKET1, station_id: S }), [SOCKET1, S]);
  assert.deepEqual(mainTargets({ kind: 'plate', evse_compact: null, station_id: S }), []);
});

test('socket photo to the station in general: the socket link goes, the station keeps it', async () => {
  const w = await world();
  const r = await movePhoto(w.env, MOD, PHOTO, { category: 'posto' }, w.fetcher, NOW);
  assert.ok('ok' in r);
  assert.deepEqual({ lost: r.lost, published: r.published, tagsPending: r.tagsPending }, { lost: [SOCKET1], published: [], tagsPending: false });
  assert.deepEqual(w.photo(), { station_id: S, evse_compact: null, kind: 'photo' });
  assert.deepEqual(w.live(), [S]);
  assert.equal(w.lostAt(SOCKET1), NOW.toISOString());
  for (const k of w.keys(SOCKET1)) assert.ok(!w.r2.has(k));
  assert.ok(w.purged.some((u) => u.endsWith(`/${SOCKET1}.jpg`)));
  // Only the socket tag changes on Panoramax.
  assert.deepEqual(w.pano.patches, [[{ action: 'delete', key: EVSE_TAG, value: 'PT*EZC*E*AMD*00051*1' }]]);
  const move = w.db.sql.prepare('SELECT from_category, to_category, moved_by, tags_synced_at FROM photo_moves').get() as Record<string, string>;
  assert.equal(move.from_category, 'tomada');
  assert.equal(move.to_category, 'posto');
  assert.equal(move.moved_by, 'mod');
  assert.ok(move.tags_synced_at);
});

test('to another socket: that socket gets it as main, the station keeps it', async () => {
  const w = await world();
  const r = await movePhoto(w.env, MOD, PHOTO, { category: 'tomada', target: 'PT*EZC*E*AMD*00051*2' }, w.fetcher, NOW);
  assert.ok('ok' in r);
  assert.deepEqual(r.published, [SOCKET2]);
  assert.deepEqual(w.live(), [S, SOCKET2]);
  for (const k of w.keys(SOCKET2)) assert.ok(w.r2.has(k));
  assert.deepEqual(w.pano.patches[0], [
    { action: 'delete', key: EVSE_TAG, value: 'PT*EZC*E*AMD*00051*1' },
    { action: 'delete', key: EVSE_TAG, value: 'PT*EZC*E*AMD*00051*2' },
    { action: 'add', key: EVSE_TAG, value: 'PT*EZC*E*AMD*00051*2' },
  ]);
});

test('to a plate: every main photo goes and none comes, the kind tag is added', async () => {
  const w = await world();
  const r = await movePhoto(w.env, MOD, PHOTO, { category: 'chapa' }, w.fetcher, NOW);
  assert.ok('ok' in r);
  assert.deepEqual(r.lost.sort(), [S, SOCKET1].sort());
  assert.deepEqual(w.live(), []);
  assert.deepEqual(w.photo(), { station_id: S, evse_compact: null, kind: 'plate' });
  assert.deepEqual(w.pano.patches[0], [
    { action: 'delete', key: KIND_TAG, value: 'plate' },
    { action: 'add', key: KIND_TAG, value: 'plate' },
    { action: 'delete', key: EVSE_TAG, value: 'PT*EZC*E*AMD*00051*1' },
  ]);
});

test('to another station of the same hub, never to one elsewhere', async () => {
  const w = await world();
  const far = await movePhoto(w.env, MOD, PHOTO, { category: 'posto', target: FAR }, w.fetcher, NOW);
  assert.deepEqual(far, { error: 'other_place', status: 400 });
  assert.deepEqual(w.live(), [S, SOCKET1]);
  const r = await movePhoto(w.env, MOD, PHOTO, { category: 'posto', target: S2 }, w.fetcher, NOW);
  assert.ok('ok' in r);
  assert.deepEqual(r.published, [S2]);
  assert.deepEqual(w.live(), [S2]);
  assert.deepEqual(w.pano.patches[0].filter((s) => s.key === SITE_TAG), [
    { action: 'delete', key: SITE_TAG, value: S },
    { action: 'delete', key: SITE_TAG, value: S2 },
    { action: 'add', key: SITE_TAG, value: S2 },
  ]);
});

test('refused: not a moderator, nothing changes, a bad category or target', async () => {
  const w = await world();
  const ana = { id: 'ana', name: 'Ana', role: 'contributor' } as SessionUser;
  assert.deepEqual(await movePhoto(w.env, ana, PHOTO, { category: 'posto' }, w.fetcher, NOW), { error: 'forbidden', status: 403 });
  assert.deepEqual(await movePhoto(w.env, MOD, PHOTO, { category: 'tomada' }, w.fetcher, NOW), { error: 'unchanged', status: 409 });
  assert.deepEqual(await movePhoto(w.env, MOD, PHOTO, { category: 'mapa' }, w.fetcher, NOW), { error: 'bad_category', status: 400 });
  assert.deepEqual(await movePhoto(w.env, MOD, PHOTO, { category: 'posto', part: 'overview' }, w.fetcher, NOW), { error: 'bad_part', status: 400 });
  assert.deepEqual(await movePhoto(w.env, MOD, PHOTO, { category: 'local', target: 'HUB-w1' }, w.fetcher, NOW), { error: 'other_place', status: 400 });
  assert.deepEqual(await movePhoto(w.env, MOD, PHOTO, { category: 'tomada', target: 'PTXXX' }, w.fetcher, NOW), { error: 'bad_target', status: 400 });
  assert.deepEqual(await movePhoto(w.env, MOD, 'nope', { category: 'posto' }, w.fetcher, NOW), { error: 'not_found', status: 404 });
  assert.equal((w.db.sql.prepare('SELECT COUNT(*) AS n FROM photo_moves').get() as { n: number }).n, 0);
});

test('D1 refusing the write (the daily limit) changes nothing, the copies stay', async () => {
  const w = await world();
  (w.env.DB as unknown as { batch: () => Promise<never> }).batch = async () => { throw new Error('D1_ERROR: too many writes'); };
  assert.deepEqual(await movePhoto(w.env, MOD, PHOTO, { category: 'chapa' }, w.fetcher, NOW), { error: 'unavailable', status: 503 });
  assert.equal(w.r2.size, 6);
  assert.deepEqual(w.live(), [S, SOCKET1]);
  assert.deepEqual(w.pano.patches, []);
});

test('a pending photo moves without touching main photos', async () => {
  const w = await world({ status: 'pending' });
  const r = await movePhoto(w.env, MOD, PHOTO, { category: 'chapa' }, w.fetcher, NOW);
  assert.ok('ok' in r);
  assert.deepEqual({ lost: r.lost, published: r.published }, { lost: [], published: [] });
  assert.equal(w.r2.size, 6);
});

test('Panoramax down: the move holds, the cron tags it later, in order', async () => {
  const w = await world({ panoDown: true });
  const r = await movePhoto(w.env, MOD, PHOTO, { category: 'posto' }, w.fetcher, NOW);
  assert.ok('ok' in r && r.tagsPending);
  const r2 = await movePhoto(w.env, MOD, PHOTO, { category: 'chapa' }, w.fetcher, new Date(NOW.getTime() + 1000));
  assert.ok('ok' in r2 && r2.tagsPending);
  assert.equal(await syncMoveTags(w.env, w.fetcher), 0);
  w.pano.down = false;
  assert.equal(await syncMoveTags(w.env, w.fetcher), 2);
  assert.equal(w.pano.patches.length, 2);
  assert.equal(w.pano.patches[0][0].key, EVSE_TAG);
  assert.equal(w.pano.patches[1][1].key, KIND_TAG);
  assert.equal(await syncMoveTags(w.env, w.fetcher), 0);
});

test('PATCH /api/v1/photos/{id}: a moderator from the site, with the category in the photo JSON', async () => {
  const w = await world();
  const real = globalThis.fetch;
  globalThis.fetch = (async (u: string, i?: RequestInit) => w.fetcher(u, i)) as typeof fetch;
  try {
    const patch = (body: unknown, headers: Record<string, string> = { origin: SITE, cookie: '__Host-oop_session=t' }) =>
      worker.fetch(new Request(`${SITE}/api/v1/photos/${PHOTO}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
      }), w.env as never, { waitUntil() {} } as never);
    assert.equal((await patch({ category: 'posto' }, {})).status, 403);
    const r = await patch({ category: 'posto' });
    assert.equal(r.status, 200);
    const body = await r.json() as Record<string, unknown>;
    assert.equal(body.moved, true);
    assert.equal(body.category, 'posto');
    const got = await worker.fetch(new Request(`${SITE}/api/v1/photos/${PHOTO}`), w.env as never, { waitUntil() {} } as never);
    assert.equal(((await got.json()) as { category: string }).category, 'posto');
  } finally {
    globalThis.fetch = real;
  }
});

test('a stale move that loses to another one, same moderator and instant, never takes the winner\'s main photos', async () => {
  const w = await world();
  // The plate move reads the photo; the socket move then runs to the end
  // just before the plate move's batch, at the same instant and by the same
  // moderator.
  const real = w.env.DB as D1Database;
  let socket: Awaited<ReturnType<typeof movePhoto>> | undefined;
  const DB = new Proxy(real, {
    get(target, key) {
      if (key === 'batch') {
        return async (stmts: D1PreparedStatement[]) => {
          socket ??= await movePhoto(w.env, MOD, PHOTO, { category: 'tomada', target: 'PT*EZC*E*AMD*00051*2' }, w.fetcher, NOW);
          return target.batch(stmts);
        };
      }
      const v = Reflect.get(target, key);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  const plate = await movePhoto({ ...w.env, DB }, MOD, PHOTO, { category: 'chapa' }, w.fetcher, NOW);
  assert.ok(socket && 'ok' in socket);
  assert.deepEqual(plate, { error: 'stale', status: 409 });
  // The station keeps the photo as main: the plate move's batch changed nothing.
  assert.ok(w.live().includes(S));
});

test('a failed R2 delete is tried again, then left for the cron', async () => {
  const w = await world();
  const bucket = w.env.PICTURES as unknown as { delete(ks: string[]): Promise<void> };
  const real = bucket.delete;
  const pending = (x: typeof w) => x.db.sql.prepare('SELECT target FROM selections WHERE credit_pending = 1').all().map((r) => r.target);
  let calls = 0;
  bucket.delete = async (ks) => { if (++calls < 2) throw new Error('R2 down'); return real(ks); };
  const r = await movePhoto(w.env, MOD, PHOTO, { category: 'posto' }, w.fetcher, NOW);
  assert.ok('ok' in r);
  assert.equal(r.storageError, undefined);
  assert.deepEqual([...w.r2].sort(), w.keys(S).sort());
  assert.ok(w.purged.some((u) => u.endsWith(`/${SOCKET1}.jpg`)));
  assert.deepEqual(pending(w), []);

  const down = await world();
  const b = down.env.PICTURES as unknown as { delete(ks: string[]): Promise<void> };
  const ok = b.delete;
  b.delete = async () => { throw new Error('R2 down'); };
  const e = await movePhoto(down.env, MOD, PHOTO, { category: 'posto' }, down.fetcher, NOW);
  assert.ok('ok' in e);
  assert.equal(e.storageError, true);
  assert.deepEqual(pending(down), [SOCKET1]);
  assert.ok(!down.purged.some((u) => u.includes(SOCKET1)));
  b.delete = ok;
  await syncCredits(down.env, down.fetcher);
  assert.deepEqual([...down.r2].sort(), down.keys(S).sort());
  assert.ok(down.purged.some((u) => u.endsWith(`/${SOCKET1}.jpg`)));
  assert.deepEqual(pending(down), []);
  assert.ok(down.lostAt(SOCKET1));
});

test('the targets are reserved before the first R2 delete starts', async () => {
  const w = await world();
  const bucket = w.env.PICTURES as unknown as { delete(ks: string[]): Promise<void> };
  const real = bucket.delete;
  const leases: unknown[] = [];
  bucket.delete = async (ks) => {
    // The target whose copies these are is still reserved.
    const target = ks[0].replace(/(\.thumb|\.full)?\.jpg$/, '');
    leases.push(`${target}:${w.db.sql.prepare('SELECT credit_pending AS c FROM selections WHERE target = ?').get(target)!.c}`);
    return real(ks);
  };
  // A plate leaves both the socket and the station.
  const r = await movePhoto(w.env, MOD, PHOTO, { category: 'chapa' }, w.fetcher, NOW);
  assert.ok('ok' in r);
  assert.equal(r.storageError, undefined);
  assert.deepEqual([...leases].sort(), [`${S}:1`, `${SOCKET1}:1`].sort());
  assert.deepEqual([...w.r2], []);
  assert.equal(w.db.sql.prepare('SELECT COUNT(*) AS n FROM selections WHERE credit_pending = 1').get()!.n, 0);
});
