// Dissolved locations (src/dissolved.ts): their «Local» photos show in the
// moderation queue to move; moving the main photo keeps the dissolved
// location's static link; nothing new becomes its main photo; the page says
// who took over. On the real SQL (test/d1.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { tokenHash } from '../src/auth.ts';
import { DISSOLVED_SQL, dissolvedPhotos, moveDissolved } from '../src/dissolved.ts';
import worker from '../src/index.ts';
import { lostTargets } from '../src/mains.ts';
import { queueHtml } from '../src/moderation.ts';
import type { PhotoEnv } from '../src/photos.ts';
import { chooseMain, publishMain, type PublishEnv } from '../src/publish.ts';
import { d1 } from './d1.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const NOW = new Date('2026-11-29T12:00:00Z');
const HUB = 'HUB-w9';
const AREA = 'EST-w20';
const S = 'EZC-AMD-00051';   // now in AREA
const S2 = 'EZC-AMD-00052';  // now in no location
const OVERVIEW = '11111111-2222-3333-4444-555555555555';
const ENTRANCE = '22222222-3333-4444-5555-666666666666';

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

// A hub the model dissolved: its area took over one station, the other is
// in no location now. The hub's overview was its main photo; an entrance
// waits in the queue.
async function world() {
  const db = d1();
  db.sql.exec(`
    INSERT INTO locations (id, level, name, lat, lon, status, updated_at) VALUES
      ('${HUB}', 'hub', 'Centro', 38.5, -9.25, 'dissolved', 'x'),
      ('${AREA}', 'estacao', 'Parque Norte', 38.5, -9.25, 'active', 'x');
    INSERT INTO location_successors (location_id, successor_id) VALUES ('${HUB}', '${AREA}');
    INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, updated_at, location_id, area_id) VALUES
      ('${S}', 'AMD-00051', 'EZC3', 'EZ', 'Posto', 38.5, -9.25, 'active', 'x', '${AREA}', '${AREA}'),
      ('${S2}', 'AMD-00052', 'EZC3', 'EZ', 'Posto 2', 38.5, -9.25, 'active', 'x', NULL, NULL);
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('mod', 1, 'Mo', 'moderator', 'x', 'x'), ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('${await tokenHash('t')}', 'mod', 'x', '2999-01-01');
    INSERT INTO photos (id, station_id, location_id, part, uploader_id, panoramax_set, panoramax_id, credit, status, created_at, approved_at) VALUES
      ('${OVERVIEW}', '${S}', '${HUB}', 'overview', 'ana', 's1', 'pic-1', 'Ana', 'published', '2026-11-29T09:00:00Z', '2026-11-29T10:00:00Z'),
      ('${ENTRANCE}', '${S2}', '${HUB}', 'entrance', 'ana', 's2', 'pic-2', 'Ana', 'pending', '2026-11-29T09:01:00Z', NULL);
    INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at) VALUES ('${HUB}', '${S}', '${OVERVIEW}', 'x', 'x');
  `);
  const r2 = new Set([`${HUB}.jpg`, `${HUB}.thumb.jpg`, `${HUB}.full.jpg`]);
  const fetcher = async (url: string) => (url.endsWith('/hd.jpg') ? new Response(jpeg(2048, 1536)) : Response.json({}));
  const staged = (k: string) => (k.endsWith('main.jpg') ? jpeg(1024, 768) : jpeg(400, 300));
  const env = {
    DB: db, PANORAMAX_TOKEN: 'token', PANORAMAX_URL: 'https://pano.test',
    PICTURES: { async put(k: string) { r2.add(k); }, async delete(ks: string[]) { for (const k of ks) r2.delete(k); } },
    STAGING: { async get(k: string) { const b = staged(k); return { arrayBuffer: async () => b.buffer } as unknown; } },
  } as unknown as PublishEnv;
  const row = (id: string) => ({ ...db.sql.prepare('SELECT station_id, kind, location_id, part FROM photos WHERE id = ?').get(id) });
  const post = (fields: Record<string, string>, e: PublishEnv = env) => moveDissolved(new Request(`${SITE}/admin/local-desfeito`, {
    method: 'POST', headers: { origin: SITE, cookie: '__Host-oop_session=t' }, body: new URLSearchParams({ lang: 'pt', ...fields }),
  }), e, fetcher as never, NOW);
  return { db, env, r2, fetcher, row, post };
}

// An import running between the queue's read and the move's write: the first
// query of movePhoto (not of the queue) triggers it.
function racing(w: Awaited<ReturnType<typeof world>>, importSql: string): PublishEnv {
  const base = (w.env as unknown as { DB: { prepare(q: string): unknown; batch: unknown } }).DB;
  let fired = false;
  return {
    ...w.env,
    DB: {
      prepare(q: string) {
        if (!fired && q.includes('SELECT p.id, p.origin,')) { fired = true; w.db.sql.exec(importSql); }
        return (base.prepare as (q: string) => unknown)(q);
      },
      batch: base.batch,
    },
  } as unknown as PublishEnv;
}

test('the queue lists the photos of dissolved locations, read from the photos side', async () => {
  const w = await world();
  const list = await dissolvedPhotos(w.env as unknown as PhotoEnv);
  assert.deepEqual(list.map((d) => [d.id, d.st_location]), [[OVERVIEW, AREA], [ENTRANCE, null]]);
  // SQLite starts at the photos_location index, not by scanning locations.
  const plan = w.db.sql.prepare(`EXPLAIN QUERY PLAN ${DISSOLVED_SQL}`).all().map((r) => String(r.detail));
  assert.match(plan[0], /photos_location/);
  assert.ok(!plan.some((d) => /^SCAN l\b/.test(d)), plan.join(' | '));

  const res = await queueHtml('pt', new Request(`${SITE}/admin/fila`, { headers: { cookie: '__Host-oop_session=t' } }),
    w.env as unknown as PhotoEnv, {});
  const page = await res.text();
  assert.match(page, /Fotos de locais desfeitos/);
  assert.match(page, /Passar para Parque Norte/);
  assert.match(page, /Passar a foto do posto/);
  // A location that comes back leaves the list by itself.
  w.db.sql.exec(`UPDATE locations SET status = 'active' WHERE id = '${HUB}'`);
  assert.deepEqual(await dissolvedPhotos(w.env as unknown as PhotoEnv), []);
});

test('moving the main photo out keeps the dissolved location’s static link, and it becomes the new location’s', async () => {
  const w = await world();
  const r = await w.post({ photo: OVERVIEW, to: 'local' });
  assert.equal(r.headers.get('location'), '/admin/fila?desfeito=ok#locais-desfeitos');
  assert.deepEqual(w.row(OVERVIEW), { station_id: S, kind: 'photo', location_id: AREA, part: 'overview' });
  // The old link keeps its photo; the area had none, so it takes it.
  assert.ok(w.r2.has(`${HUB}.jpg`));
  assert.ok(w.r2.has(`${AREA}.jpg`));
  const live = w.db.sql.prepare('SELECT target FROM selections WHERE photo_id = ? AND lost_at IS NULL ORDER BY target').all(OVERVIEW)
    .map((x) => x.target);
  assert.deepEqual(live, [AREA, HUB].sort());
  // Done: it leaves the list.
  assert.deepEqual((await dissolvedPhotos(w.env as unknown as PhotoEnv)).map((d) => d.id), [ENTRANCE]);
});

test('a move from the queue does not commit once the import restored the hub or the station', async () => {
  // The hub comes back while the moderator's move is in flight: nothing moves.
  const w = await world();
  const back = racing(w, `UPDATE locations SET status = 'active' WHERE id = '${HUB}'`);
  assert.equal((await w.post({ photo: OVERVIEW, to: 'local' }, back)).headers.get('location'),
    '/admin/fila?desfeito=move#locais-desfeitos');
  assert.deepEqual(w.row(OVERVIEW), { station_id: S, kind: 'photo', location_id: HUB, part: 'overview' });
  assert.equal((w.db.sql.prepare('SELECT COUNT(*) AS n FROM photo_moves').get() as { n: number }).n, 0);

  // The station gets a location again while the move to a station photo is in flight.
  const x = await world();
  const placed = racing(x, `UPDATE stations SET location_id = '${AREA}', area_id = '${AREA}' WHERE id = '${S2}'`);
  assert.equal((await x.post({ photo: ENTRANCE, to: 'posto' }, placed)).headers.get('location'),
    '/admin/fila?desfeito=move#locais-desfeitos');
  assert.deepEqual(x.row(ENTRANCE), { station_id: S2, kind: 'photo', location_id: HUB, part: 'entrance' });
  assert.equal((x.db.sql.prepare('SELECT COUNT(*) AS n FROM photo_moves').get() as { n: number }).n, 0);
});

test('a photo whose station is in no location becomes a station photo; the wrong button is refused', async () => {
  const w = await world();
  assert.equal((await w.post({ photo: ENTRANCE, to: 'local' })).headers.get('location'), '/admin/fila?desfeito=stale#locais-desfeitos');
  assert.equal((await w.post({ photo: OVERVIEW, to: 'posto' })).headers.get('location'), '/admin/fila?desfeito=stale#locais-desfeitos');
  assert.equal((await w.post({ photo: 'nope', to: 'posto' })).headers.get('location'), '/admin/fila?desfeito=bad#locais-desfeitos');
  assert.equal((await w.post({ photo: ENTRANCE, to: 'posto' })).headers.get('location'), '/admin/fila?desfeito=ok#locais-desfeitos');
  assert.deepEqual(w.row(ENTRANCE), { station_id: S2, kind: 'photo', location_id: null, part: null });
  // Not from another site.
  const other = await moveDissolved(new Request(`${SITE}/admin/local-desfeito`, {
    method: 'POST', headers: { origin: 'https://evil.test', cookie: '__Host-oop_session=t' }, body: new URLSearchParams({ photo: OVERVIEW, to: 'local' }),
  }), w.env, w.fetcher as never, NOW);
  assert.equal(other.status, 403);
});

test('nothing becomes a dissolved location’s main photo, and it is not listed as lost', async () => {
  const w = await world();
  w.db.sql.exec(`
    INSERT INTO photos (id, station_id, location_id, part, uploader_id, panoramax_id, credit, status, created_at, approved_at) VALUES
      ('33333333-4444-5555-6666-777777777777', '${S}', '${HUB}', 'overview', 'ana', 'pic-3', 'Ana', 'published', 'x', '2026-11-29T11:00:00Z');
    UPDATE selections SET lost_at = 'y', published_at = NULL WHERE target = '${HUB}';
  `);
  assert.deepEqual(await publishMain(w.env, '33333333-4444-5555-6666-777777777777', 'mod', w.fetcher as never, NOW), []);
  assert.deepEqual((await chooseMain(w.env, HUB, '33333333-4444-5555-6666-777777777777', 'mod', w.fetcher as never, NOW)).targets, []);
  assert.deepEqual(await lostTargets(w.env as unknown as PhotoEnv), []);
});

test('the page and the API of a dissolved location say who took over', async () => {
  const w = await world();
  const get = (path: string) => worker.fetch(new Request(SITE + path), { DB: w.db } as never, {} as never);
  const page = await (await get(`/locais/${HUB}`)).text();
  assert.match(page, /Agora estão em:/);
  assert.match(page, new RegExp(`href="/locais/${AREA}">Parque Norte</a>`));
  const body = await (await get(`/api/v1/locations/${HUB}`)).json() as { status: string; successors: { id: string; level: string }[] };
  assert.equal(body.status, 'dissolved');
  assert.deepEqual(body.successors.map((x) => [x.id, x.level]), [[AREA, 'stationArea']]);
  const active = await (await get(`/api/v1/locations/${AREA}`)).json() as { successors: unknown[] };
  assert.deepEqual(active.successors, []);
});
