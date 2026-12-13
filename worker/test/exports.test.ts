// R2-backed precomputed exports (/api/v1/photos.json and /sitemap.xml):
// verifies fingerprint-gated cron builds, generation-keyed R2 & Cache API
// serving (1 PK lookup in import_state, 0 table scans), error isolation,
// purge-queue fallback, and race-free invalidation on takedown.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import worker from '../src/index.ts';
import {
  EXPORT_GEN_SQL, PHOTOS_FINGERPRINT_SQL, STALE_KEY_PREFIX, photosExportKey, sitemapKey,
  invalidateExports, loadPhotosExportBody, loadSitemapXml, refreshExports, writePhotosExport, writeSitemap,
} from '../src/exports.ts';
import { changeCredit } from '../src/credit.ts';
import { hideCopies } from '../src/takedown.ts';
import { PICTURES } from '../src/pages.ts';
import { FORCED_HOUR } from '../src/sites.ts';
import { d1 } from './d1.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const quiet = new Date(Date.UTC(2026, 11, 13, (FORCED_HOUR + 1) % 24, 17));
const forced = new Date(Date.UTC(2026, 11, 13, FORCED_HOUR, 17));

function bucket() {
  const objects = new Map<string, { body: string; customMetadata?: Record<string, string> }>();
  let puts = 0;
  return {
    objects,
    puts: () => puts,
    async head(key: string) {
      const o = objects.get(key);
      return o ? { customMetadata: o.customMetadata } : null;
    },
    async get(key: string) {
      const o = objects.get(key);
      return o ? { text: async () => o.body } : null;
    },
    async put(key: string, body: string, opts?: { customMetadata?: Record<string, string> }) {
      puts++;
      objects.set(key, { body, customMetadata: opts?.customMetadata });
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k);
    },
  };
}

function world() {
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, code, name, lat, lon, source, status, updated_at)
    VALUES ('EDP-LSB-00001', 'LSB-00001', 'Lisboa', 38.72, -9.14, 'nap', 'active', '2026-12-01T00:00:00Z');
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at)
    VALUES ('u1', 1, 'Ana', 'contributor', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
    INSERT INTO photos (id, station_id, uploader_id, panoramax_set, panoramax_id, credit, status, approved_by, approved_at, created_at)
    VALUES ('p1', 'EDP-LSB-00001', 'u1', 's1', 'pano-1', 'Ana', 'published', 'u1', '2026-12-02T00:00:00Z', '2026-12-02T00:00:00Z');
  `);
  return db;
}

test('PHOTOS_FINGERPRINT_SQL searches an index for every subquery (never scans a table)', () => {
  const db = world();
  const plan = db.sql.prepare(`EXPLAIN QUERY PLAN ${PHOTOS_FINGERPRINT_SQL}`).all() as { detail: string }[];
  const ops = plan.map((p) => p.detail).filter((d) => /^(SCAN|SEARCH) /.test(d) && d !== 'SCAN CONSTANT ROW');
  assert.equal(ops.length, 9, ops.join('\n'));
  assert.ok(ops.every((d) => d.startsWith('SEARCH ')), ops.join('\n'));
});

test('refreshExports builds once, skips when unchanged, rebuilds photos on publish and sitemap on FORCED_HOUR', async () => {
  const db = world();
  const r2 = bucket();
  const purges: string[][] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    if (url.includes('/purge_cache')) purges.push(JSON.parse(String(init!.body)).files);
    return new Response('{}');
  };
  const env = { DB: db, PICTURES: r2, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 't' } as never;

  // First run: both missing, both built (export_gen = 1, rev 0 -> 1).
  assert.deepEqual(await refreshExports(env, quiet, fetcher), { photos: true, sitemap: true });
  assert.equal(r2.puts(), 2);
  assert.ok(r2.objects.has(photosExportKey('1', '1')));
  assert.ok(r2.objects.has(sitemapKey('1', '1')));
  assert.deepEqual(purges, [[`${SITE}/api/v1/photos.json`, `${SITE}/sitemap.xml`]]);

  // Quiet hour with no changes: neither rebuilt.
  purges.length = 0;
  assert.deepEqual(await refreshExports(env, quiet, fetcher), { photos: false, sitemap: false });
  assert.equal(r2.puts(), 2);
  assert.deepEqual(purges, []);

  // A new published photo flips the O(1) counter + approved_at -> rebuilds photos.json only (rev 1 -> 2, old key deleted).
  db.sql.exec(`
    INSERT INTO photos (id, station_id, uploader_id, panoramax_set, panoramax_id, credit, status, approved_by, approved_at, created_at)
    VALUES ('p2', 'EDP-LSB-00001', 'u1', 's1', 'pano-2', 'Ana', 'published', 'u1', '2026-12-03T00:00:00Z', '2026-12-03T00:00:00Z');
  `);
  assert.deepEqual(await refreshExports(env, quiet, fetcher), { photos: true, sitemap: false });
  assert.equal(r2.objects.has(photosExportKey('1', '1')), false, 'superseded photos snapshot should be cleaned up');
  assert.equal((JSON.parse(r2.objects.get(photosExportKey('1', '2'))!.body) as { count: number }).count, 2);
  assert.deepEqual(purges, [[`${SITE}/api/v1/photos.json`, `${PICTURES}/${photosExportKey('1', '1')}`]]);

  // FORCED_HOUR rebuilds both and purges both retired pictures.* snapshot URLs.
  purges.length = 0;
  assert.deepEqual(await refreshExports(env, forced, fetcher), { photos: true, sitemap: true });
  assert.ok(r2.objects.has(photosExportKey('1', '3')));
  assert.ok(r2.objects.has(sitemapKey('1', '2')));
  assert.deepEqual(purges, [[
    `${SITE}/api/v1/photos.json`,
    `${SITE}/sitemap.xml`,
    `${PICTURES}/${photosExportKey('1', '2')}`,
    `${PICTURES}/${sitemapKey('1', '1')}`,
  ]]);
});

test('refreshExports isolates photos/sitemap errors and queues failed edge purges in purge_queue', async () => {
  const db = world();
  const r2 = bucket();
  let failPhotosHead = true;
  const flakyR2 = {
    ...r2,
    async head(key: string) {
      if (failPhotosHead && key.includes('photos')) throw new Error('R2 photos head failed');
      return r2.head(key);
    },
  };
  const failingPurge = async () => new Response('err', { status: 500 });
  const env = { DB: db, PICTURES: flakyR2, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 't' } as never;

  // Photos throws, sitemap still succeeds and queues /sitemap.xml when purge fails.
  assert.deepEqual(await refreshExports(env, quiet, failingPurge), { photos: false, sitemap: true });
  assert.ok(r2.objects.has(sitemapKey('1', '1')));
  const queued = (db.sql.prepare(`SELECT url FROM purge_queue ORDER BY url`).all() as { url: string }[]).map((r) => r.url);
  assert.deepEqual(queued, [`${SITE}/sitemap.xml`]);

  // Once photos recovers, it builds and queues /api/v1/photos.json without rebuilding sitemap.
  failPhotosHead = false;
  assert.deepEqual(await refreshExports(env, quiet, failingPurge), { photos: true, sitemap: false });
  const queued2 = (db.sql.prepare(`SELECT url FROM purge_queue ORDER BY url`).all() as { url: string }[]).map((r) => r.url);
  assert.deepEqual(queued2, [`${SITE}/api/v1/photos.json`, `${SITE}/sitemap.xml`]);
});

test('/api/v1/photos.json and /sitemap.xml serve from R2 without scanning tables, and fall back if R2 body read fails', async () => {
  const db = world();
  const r2 = bucket();
  await refreshExports({ DB: db, PICTURES: r2 } as never, quiet);

  // Only import_state PK lookup is allowed when R2 holds the active snapshots.
  const onlyImportStateDb = {
    prepare(sql: string) {
      if (!sql.includes('import_state')) throw new Error(`unexpected D1 query: ${sql}`);
      return db.prepare(sql);
    },
  };
  const pRes = await worker.fetch(new Request(`${SITE}/api/v1/photos.json`), { DB: onlyImportStateDb, PICTURES: r2 } as never, { waitUntil() {} } as never);
  assert.equal(pRes.status, 200);
  assert.equal((await pRes.json() as { count: number }).count, 1);

  const sRes = await worker.fetch(new Request(`${SITE}/sitemap.xml`), { DB: onlyImportStateDb, PICTURES: r2 } as never, { waitUntil() {} } as never);
  assert.equal(sRes.status, 200);
  assert.match(await sRes.text(), /\/p\/p1</);

  // R2 obj.text() failure falls back cleanly to D1 instead of returning 500.
  const brokenBodyR2 = {
    ...r2,
    async get() { return { text: async () => { throw new Error('stream read failed'); } }; },
  };
  const pFallback = await worker.fetch(new Request(`${SITE}/api/v1/photos.json`), { DB: db, PICTURES: brokenBodyR2 } as never, { waitUntil() {} } as never);
  assert.equal(pFallback.status, 200);
  assert.equal((await pFallback.json() as { count: number }).count, 1);

  const sFallback = await worker.fetch(new Request(`${SITE}/sitemap.xml`), { DB: db, PICTURES: brokenBodyR2 } as never, { waitUntil() {} } as never);
  assert.equal(sFallback.status, 200);
  assert.match(await sFallback.text(), /\/p\/p1</);

  // Takedown bumps export_gen and deletes recorded R2 snapshots; next request rebuilds cleanly from D1.
  db.sql.exec(`UPDATE photos SET status = 'hidden' WHERE id = 'p1'; ${EXPORT_GEN_SQL};`);
  await invalidateExports({ DB: db, PICTURES: r2 } as never, true);
  assert.equal(r2.objects.size, 0);

  const pAfter = await worker.fetch(new Request(`${SITE}/api/v1/photos.json`), { DB: db, PICTURES: r2 } as never, { waitUntil(p: Promise<unknown>) { void p; } } as never);
  assert.equal((await pAfter.json() as { count: number }).count, 0);
  const sAfter = await worker.fetch(new Request(`${SITE}/sitemap.xml`), { DB: db, PICTURES: r2 } as never, { waitUntil(p: Promise<unknown>) { void p; } } as never);
  assert.doesNotMatch(await sAfter.text(), /\/p\/p1</);
});

test('generation-keyed Cache API prevents an in-flight response from refilling after a concurrent takedown', async (t) => {
  const store = new Map<string, Response>();
  (globalThis as { caches?: unknown }).caches = {
    default: {
      async match(req: Request) { return store.get(req.url)?.clone(); },
      async put(req: Request, res: Response) { store.set(req.url, res); },
    },
  };
  t.after(() => { delete (globalThis as { caches?: unknown }).caches; });

  const db = world();
  const r2 = bucket();
  const deferredPuts: Promise<unknown>[] = [];
  const ctx = { waitUntil(p: Promise<unknown>) { deferredPuts.push(p); } } as never;

  // Request 1 starts before takedown (export_gen = 0) and queues its Cache API put.
  const r1 = await worker.fetch(new Request(`${SITE}/api/v1/photos.json`), { DB: db, PICTURES: r2 } as never, ctx);
  assert.equal((await r1.json() as { count: number }).count, 1);

  // Takedown bumps export_gen to 1 BEFORE Request 1's deferred cache put settles.
  db.sql.exec(`UPDATE photos SET status = 'hidden' WHERE id = 'p1'; ${EXPORT_GEN_SQL};`);
  await Promise.all(deferredPuts);

  // Request 2 reads export_gen = 1, misses Request 1's stale cache entry (keyed by gen 0),
  // and immediately returns 0 photos.
  const r2Res = await worker.fetch(new Request(`${SITE}/api/v1/photos.json`), { DB: db, PICTURES: r2 } as never, { waitUntil() {} } as never);
  assert.equal((await r2Res.json() as { count: number }).count, 0);
});

test('export_gen prevents stale snapshot builds from ever exposing hidden records and triggers refresh after relocation/alias', async () => {
  const db = world();
  const r2 = bucket();
  await refreshExports({ DB: db, PICTURES: r2 } as never, quiet);

  // Bumping export_gen (as relocatePhotos and confirmRedrawn do) advances the active
  // snapshot keys so both photos.json and sitemap.xml refresh on the next cron run.
  db.sql.exec(EXPORT_GEN_SQL);
  assert.deepEqual(await refreshExports({ DB: db, PICTURES: r2 } as never, quiet), { photos: true, sitemap: true });

  // Simulate a takedown bumping export_gen while r2.put is in flight:
  // safePutSnapshot writes to the old generation key (never readable under the new gen)
  // and deletes the orphaned object immediately when CAS fails.
  r2.objects.clear();
  let bumpedDuringPut = false;
  const racingR2 = {
    ...r2,
    async put(key: string, body: string, opts?: { customMetadata?: Record<string, string> }) {
      await r2.put(key, body, opts);
      if (!bumpedDuringPut) {
        bumpedDuringPut = true;
        db.sql.exec(`UPDATE photos SET status = 'hidden' WHERE id = 'p1'; ${EXPORT_GEN_SQL};`);
      }
    },
  };
  await loadPhotosExportBody({ DB: db, PICTURES: racingR2 } as never);
  assert.equal(r2.objects.size, 0, 'stale photos.json must not remain in R2');

  bumpedDuringPut = false;
  await loadSitemapXml({ DB: db, PICTURES: racingR2 } as never);
  assert.equal(r2.objects.size, 0, 'stale sitemap.xml must not remain in R2');

  // Same protection on cron writers.
  bumpedDuringPut = false;
  assert.equal(await writePhotosExport({ DB: db, PICTURES: racingR2 } as never), false);
  assert.equal(r2.objects.size, 0);

  bumpedDuringPut = false;
  assert.equal(await writeSitemap({ DB: db, PICTURES: racingR2 } as never), false);
  assert.equal(r2.objects.size, 0);
});

test('failed sitemap R2 delete is recorded and retried by hideCopies; failed sitemap edge purge is queued', async () => {
  const db = world();
  const r2 = bucket();
  await refreshExports({ DB: db, PICTURES: r2 } as never, quiet);
  const activeSitemap = sitemapKey('1', '1');
  assert.equal(r2.objects.has(activeSitemap), true);

  let failDelete = true;
  let failPurge = false;
  const flakyR2 = {
    ...r2,
    async delete(keys: string | string[]) {
      if (failDelete) throw new Error('R2 delete failed');
      await r2.delete(keys);
    },
  };
  const purges: string[][] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    if (url.includes('/purge_cache')) {
      purges.push(JSON.parse(String(init!.body)).files);
      if (failPurge) return new Response('err', { status: 500 });
    }
    return new Response('{}');
  };
  const env = { DB: db, PICTURES: flakyR2, PANORAMAX_TOKEN: 't', CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 'c' } as never;

  // First attempt: hides photo, R2 delete fails -> recorded in `failed`, sitemap_dirty stays '1'.
  const f1 = await hideCopies(env, 'p1', fetcher);
  assert.ok(f1.includes('pictures'));
  assert.equal(r2.objects.has(activeSitemap), true);
  assert.equal((db.sql.prepare(`SELECT value FROM import_state WHERE key = 'sitemap_dirty'`).get() as { value: string }).value, '1');

  // Retry (now hid === false): R2 delete succeeds, edge purge fails -> sitemap_dirty clears
  // AND /sitemap.xml + deleted pictures.* snapshot object URLs are queued in purge_queue.
  failDelete = false;
  failPurge = true;
  purges.length = 0;
  const f2 = await hideCopies(env, 'p1', fetcher);
  assert.deepEqual(f2, ['purge']);
  assert.equal(r2.objects.has(activeSitemap), false);
  assert.ok(purges[0].includes(`${SITE}/sitemap.xml`));
  assert.ok(purges[0].includes(`${PICTURES}/${activeSitemap}`));
  assert.ok(purges[0].includes(`${PICTURES}/${photosExportKey('1', '1')}`));
  assert.equal((db.sql.prepare(`SELECT value FROM import_state WHERE key = 'sitemap_dirty'`).get() as { value: string }).value, '0');
  const queued = (db.sql.prepare(`SELECT url FROM purge_queue ORDER BY url`).all() as { url: string }[]).map((r) => r.url);
  assert.deepEqual(queued, [
    `${SITE}/sitemap.xml`,
    `${PICTURES}/${photosExportKey('1', '1')}`,
    `${PICTURES}/${activeSitemap}`,
  ]);
});

test('failed superseded snapshot deletions stay queued in export_stale_keys until R2 recovers', async () => {
  const db = world();
  const r2 = bucket();
  await refreshExports({ DB: db, PICTURES: r2 } as never, quiet);
  const oldSitemap = sitemapKey('1', '1');
  assert.equal(r2.objects.has(oldSitemap), true);

  // Takedown bumps export_gen, but R2 delete fails.
  let failDelete = true;
  const flakyR2 = {
    ...r2,
    async delete(keys: string | string[]) {
      if (failDelete) throw new Error('R2 delete failed');
      await r2.delete(keys);
    },
  };
  const env = { DB: db, PICTURES: flakyR2, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 't' } as never;
  const purges: string[][] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    if (url.includes('/purge_cache')) purges.push(JSON.parse(String(init!.body)).files);
    return new Response('{}');
  };

  db.sql.exec(`UPDATE photos SET status = 'hidden' WHERE id = 'p1'; ${EXPORT_GEN_SQL};`);
  // Clean rebuild succeeds while R2 delete is still failing -> old key is recorded as its own atomic row.
  assert.deepEqual(await refreshExports(env, quiet, fetcher), { photos: true, sitemap: true });
  assert.equal(r2.objects.has(oldSitemap), true, 'old object still exists until R2 delete recovers');
  const stale = db.sql.prepare(`SELECT key FROM import_state WHERE key = ?`).get(STALE_KEY_PREFIX + oldSitemap);
  assert.ok(stale, 'expected atomic export_stale:<key> row');

  // Once R2 recovers, the next hourly refresh deletes the queued stale keys and purges their pictures.* URLs.
  failDelete = false;
  purges.length = 0;
  await refreshExports(env, quiet, fetcher);
  assert.equal(r2.objects.has(oldSitemap), false);
  assert.equal(db.sql.prepare(`SELECT key FROM import_state WHERE key = ?`).get(STALE_KEY_PREFIX + oldSitemap), undefined);
  assert.ok(purges.flat().includes(`${PICTURES}/${oldSitemap}`));
});

test('failed D1 pointer commit cleans up uploaded R2 snapshot object', async () => {
  const db = world();
  const r2 = bucket();
  const failingBatchDb = {
    prepare: db.prepare,
    async batch() { throw new Error('D1 batch failed'); },
  };
  await loadPhotosExportBody({ DB: failingBatchDb, PICTURES: r2 } as never);
  assert.equal(r2.puts(), 1);
  assert.equal(r2.objects.size, 0, 'orphaned upload must be deleted when DB.batch rejects');
});

test('credit edit bumps export_gen atomically so photos.json rebuilds even after author_tag_old clears', async () => {
  const db = world();
  const r2 = bucket();
  await refreshExports({ DB: db, PICTURES: r2 } as never, quiet);

  const res = await changeCredit(db as never, 'u1', 'Novo Nome', new Date('2026-12-13T10:00:00Z'));
  assert.deepEqual(res, { credit: 'Novo Nome' });
  // Simulate Panoramax author-tag sync finishing before the next hourly cron run.
  db.sql.exec(`UPDATE photos SET author_tag_old = NULL WHERE id = 'p1'`);

  // Because setCredit bumped export_gen atomically, refreshExports still rebuilds photos.json.
  const ran = await refreshExports({ DB: db, PICTURES: r2 } as never, quiet);
  assert.equal(ran.photos, true);
  const latestKey = (db.sql.prepare(`SELECT value FROM import_state WHERE key = 'photos_r2_key'`).get() as { value: string }).value;
  const body = JSON.parse(r2.objects.get(latestKey)!.body) as { photos: { credit: string }[] };
  assert.equal(body.photos[0].credit, 'Novo Nome');
});
