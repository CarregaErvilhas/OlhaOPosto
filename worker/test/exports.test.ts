// R2-backed precomputed exports (/api/v1/photos.json and /sitemap.xml):
// verifies fingerprint-gated cron builds (including station metadata imports),
// private STAGING bucket storage, attempt-scoped object keys + pointer CAS,
// generation-keyed Cache API serving (1 PK lookup in import_state, 0 table
// scans), error isolation, purge-queue fallback, and race-free takedown cleanup.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import worker from '../src/index.ts';
import {
  EXPORT_GEN_SQL, PHOTOS_FINGERPRINT_SQL, STALE_KEY_PREFIX, photosExportPrefix, sitemapPrefix,
  invalidateExports, loadPhotosExportBody, loadSitemapXml, refreshExports, writePhotosExport, writeSitemap,
} from '../src/exports.ts';
import { changeCredit } from '../src/credit.ts';
import { hideCopies } from '../src/takedown.ts';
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

const stateVal = (db: ReturnType<typeof d1>, key: string) =>
  (db.sql.prepare(`SELECT value FROM import_state WHERE key = ?`).get(key) as { value: string } | undefined)?.value;

test('PHOTOS_FINGERPRINT_SQL searches an index for every subquery (never scans a table)', () => {
  const db = world();
  const plan = db.sql.prepare(`EXPLAIN QUERY PLAN ${PHOTOS_FINGERPRINT_SQL}`).all() as { detail: string }[];
  const ops = plan.map((p) => p.detail).filter((d) => /^(SCAN|SEARCH) /.test(d) && d !== 'SCAN CONSTANT ROW');
  assert.equal(ops.length, 11, ops.join('\n'));
  assert.ok(ops.every((d) => d.startsWith('SEARCH ')), ops.join('\n'));
});

test('refreshExports builds once, skips when unchanged, rebuilds photos on publish/station-import and sitemap on FORCED_HOUR', async () => {
  const db = world();
  const r2 = bucket();
  const purges: string[][] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    if (url.includes('/purge_cache')) purges.push(JSON.parse(String(init!.body)).files);
    return new Response('{}');
  };
  const env = { DB: db, STAGING: r2, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 't' } as never;

  // First run: both missing, both built (export_gen = 1, rev 0 -> 1).
  assert.deepEqual(await refreshExports(env, quiet, fetcher), { photos: true, sitemap: true });
  assert.equal(r2.puts(), 2);
  const firstPhotosKey = stateVal(db, 'photos_r2_key')!;
  const firstSitemapKey = stateVal(db, 'sitemap_r2_key')!;
  assert.ok(firstPhotosKey.startsWith(photosExportPrefix('1', '1')));
  assert.ok(firstSitemapKey.startsWith(sitemapPrefix('1', '1')));
  assert.ok(r2.objects.has(firstPhotosKey));
  assert.ok(r2.objects.has(firstSitemapKey));
  assert.deepEqual(purges, [[`${SITE}/api/v1/photos.json`, `${SITE}/sitemap.xml`]]);

  // Quiet hour with no changes: neither rebuilt.
  purges.length = 0;
  assert.deepEqual(await refreshExports(env, quiet, fetcher), { photos: false, sitemap: false });
  assert.equal(r2.puts(), 2);
  assert.deepEqual(purges, []);

  // A new published photo flips the O(1) counter + approved_at -> rebuilds photos.json only (old key deleted).
  db.sql.exec(`
    INSERT INTO photos (id, station_id, uploader_id, panoramax_set, panoramax_id, credit, status, approved_by, approved_at, created_at)
    VALUES ('p2', 'EDP-LSB-00001', 'u1', 's1', 'pano-2', 'Ana', 'published', 'u1', '2026-12-03T00:00:00Z', '2026-12-03T00:00:00Z');
  `);
  assert.deepEqual(await refreshExports(env, quiet, fetcher), { photos: true, sitemap: false });
  assert.equal(r2.objects.has(firstPhotosKey), false, 'superseded photos snapshot should be cleaned up');
  const secondPhotosKey = stateVal(db, 'photos_r2_key')!;
  assert.ok(secondPhotosKey.startsWith(photosExportPrefix('1', '2')));
  assert.equal((JSON.parse(r2.objects.get(secondPhotosKey)!.body) as { count: number }).count, 2);
  assert.deepEqual(purges, [[`${SITE}/api/v1/photos.json`]]);

  // Station-only metadata import updates stations_applied (even without photo changes) -> rebuilds photos.json.
  purges.length = 0;
  db.sql.exec(`
    UPDATE stations SET name = 'Lisboa Centro' WHERE id = 'EDP-LSB-00001';
    INSERT INTO import_state (key, value) VALUES ('stations_applied', '2026-12-13T12:00:00Z')
      ON CONFLICT (key) DO UPDATE SET value = excluded.value;
  `);
  assert.deepEqual(await refreshExports(env, quiet, fetcher), { photos: true, sitemap: false });
  const thirdPhotosKey = stateVal(db, 'photos_r2_key')!;
  assert.ok(thirdPhotosKey.startsWith(photosExportPrefix('1', '3')));
  assert.equal(r2.objects.has(secondPhotosKey), false);
  assert.deepEqual(purges, [[`${SITE}/api/v1/photos.json`]]);

  // FORCED_HOUR rebuilds both.
  purges.length = 0;
  assert.deepEqual(await refreshExports(env, forced, fetcher), { photos: true, sitemap: true });
  assert.ok(stateVal(db, 'photos_r2_key')!.startsWith(photosExportPrefix('1', '4')));
  assert.ok(stateVal(db, 'sitemap_r2_key')!.startsWith(sitemapPrefix('1', '2')));
  assert.deepEqual(purges, [[`${SITE}/api/v1/photos.json`, `${SITE}/sitemap.xml`]]);
});

test('refreshExports isolates photos/sitemap errors and queues failed edge purges in purge_queue', async () => {
  const db = world();
  const r2 = bucket();
  await refreshExports({ DB: db, STAGING: r2 } as never, quiet);
  // Make photos.head fail while sitemap is dirty so sitemap still refreshes.
  db.sql.exec(`UPDATE import_state SET value = '1' WHERE key = 'sitemap_dirty'`);
  let failPhotosHead = true;
  const flakyR2 = {
    ...r2,
    async head(key: string) {
      if (failPhotosHead && key.includes('photos')) throw new Error('R2 photos head failed');
      return r2.head(key);
    },
  };
  const failingPurge = async () => new Response('err', { status: 500 });
  const env = { DB: db, STAGING: flakyR2, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 't' } as never;

  assert.deepEqual(await refreshExports(env, quiet, failingPurge), { photos: false, sitemap: true });
  const queued = (db.sql.prepare(`SELECT url FROM purge_queue ORDER BY url`).all() as { url: string }[]).map((r) => r.url);
  assert.deepEqual(queued, [`${SITE}/sitemap.xml`]);

  // Once photos recovers and a new photo exists, it builds and queues /api/v1/photos.json without rebuilding sitemap.
  failPhotosHead = false;
  db.sql.exec(`
    INSERT INTO photos (id, station_id, uploader_id, panoramax_set, panoramax_id, credit, status, approved_by, approved_at, created_at)
    VALUES ('p2', 'EDP-LSB-00001', 'u1', 's1', 'pano-2', 'Ana', 'published', 'u1', '2026-12-03T00:00:00Z', '2026-12-03T00:00:00Z');
  `);
  assert.deepEqual(await refreshExports(env, quiet, failingPurge), { photos: true, sitemap: false });
  const queued2 = (db.sql.prepare(`SELECT url FROM purge_queue ORDER BY url`).all() as { url: string }[]).map((r) => r.url);
  assert.deepEqual(queued2, [`${SITE}/api/v1/photos.json`, `${SITE}/sitemap.xml`]);
});

test('/api/v1/photos.json and /sitemap.xml serve from STAGING R2 without scanning tables, and fall back if R2 body read fails', async () => {
  const db = world();
  const r2 = bucket();
  await refreshExports({ DB: db, STAGING: r2 } as never, quiet);

  // Only import_state PK lookup is allowed when STAGING R2 holds the active snapshots.
  const onlyImportStateDb = {
    prepare(sql: string) {
      if (!sql.includes('import_state')) throw new Error(`unexpected D1 query: ${sql}`);
      return db.prepare(sql);
    },
  };
  const pRes = await worker.fetch(new Request(`${SITE}/api/v1/photos.json`), { DB: onlyImportStateDb, STAGING: r2 } as never, { waitUntil() {} } as never);
  assert.equal(pRes.status, 200);
  assert.equal((await pRes.json() as { count: number }).count, 1);

  const sRes = await worker.fetch(new Request(`${SITE}/sitemap.xml`), { DB: onlyImportStateDb, STAGING: r2 } as never, { waitUntil() {} } as never);
  assert.equal(sRes.status, 200);
  assert.match(await sRes.text(), /\/p\/p1</);

  // R2 obj.text() failure falls back cleanly to D1 without replacing the active R2 snapshot.
  const putsBefore = r2.puts();
  const keyBefore = stateVal(db, 'photos_r2_key');
  const brokenBodyR2 = {
    ...r2,
    async get() { return { text: async () => { throw new Error('stream read failed'); } }; },
  };
  const pFallback = await worker.fetch(new Request(`${SITE}/api/v1/photos.json`), { DB: db, STAGING: brokenBodyR2 } as never, { waitUntil() {} } as never);
  assert.equal(pFallback.status, 200);
  assert.equal((await pFallback.json() as { count: number }).count, 1);
  assert.equal(r2.puts(), putsBefore, 'R2 read-error fallback must not overwrite the active snapshot under the same token');
  assert.equal(stateVal(db, 'photos_r2_key'), keyBefore);

  const sFallback = await worker.fetch(new Request(`${SITE}/sitemap.xml`), { DB: db, STAGING: brokenBodyR2 } as never, { waitUntil() {} } as never);
  assert.equal(sFallback.status, 200);
  assert.match(await sFallback.text(), /\/p\/p1</);

  // Takedown bumps export_gen and deletes recorded STAGING R2 snapshots; next request rebuilds cleanly from D1.
  db.sql.exec(`UPDATE photos SET status = 'hidden' WHERE id = 'p1'; ${EXPORT_GEN_SQL};`);
  await invalidateExports({ DB: db, STAGING: r2 } as never, true, stateVal(db, 'export_gen'));
  assert.equal(r2.objects.size, 0);

  const pAfter = await worker.fetch(new Request(`${SITE}/api/v1/photos.json`), { DB: db, STAGING: r2 } as never, { waitUntil(p: Promise<unknown>) { void p; } } as never);
  assert.equal((await pAfter.json() as { count: number }).count, 0);
  const sAfter = await worker.fetch(new Request(`${SITE}/sitemap.xml`), { DB: db, STAGING: r2 } as never, { waitUntil(p: Promise<unknown>) { void p; } } as never);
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

  const r1 = await worker.fetch(new Request(`${SITE}/api/v1/photos.json`), { DB: db, STAGING: r2 } as never, ctx);
  assert.equal((await r1.json() as { count: number }).count, 1);

  db.sql.exec(`UPDATE photos SET status = 'hidden' WHERE id = 'p1'; ${EXPORT_GEN_SQL};`);
  await Promise.all(deferredPuts);

  const r2Res = await worker.fetch(new Request(`${SITE}/api/v1/photos.json`), { DB: db, STAGING: r2 } as never, { waitUntil() {} } as never);
  assert.equal((await r2Res.json() as { count: number }).count, 0);
});

test('export_gen prevents stale snapshot builds from exposing hidden records and triggers refresh after relocation/alias', async () => {
  const db = world();
  const r2 = bucket();
  await refreshExports({ DB: db, STAGING: r2 } as never, quiet);

  // Bumping export_gen advances the active snapshot keys so both exports refresh.
  db.sql.exec(EXPORT_GEN_SQL);
  assert.deepEqual(await refreshExports({ DB: db, STAGING: r2 } as never, quiet), { photos: true, sitemap: true });

  // Simulate a takedown bumping export_gen while r2.put is in flight.
  r2.objects.clear();
  db.sql.exec(`DELETE FROM import_state WHERE key IN ('photos_r2_key', 'sitemap_r2_key')`);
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
  await loadPhotosExportBody({ DB: db, STAGING: racingR2 } as never);
  assert.equal(r2.objects.size, 0, 'stale photos.json must not remain in R2');

  bumpedDuringPut = false;
  await loadSitemapXml({ DB: db, STAGING: racingR2 } as never);
  assert.equal(r2.objects.size, 0, 'stale sitemap.xml must not remain in R2');

  bumpedDuringPut = false;
  assert.equal(await writePhotosExport({ DB: db, STAGING: racingR2 } as never), false);
  assert.equal(r2.objects.size, 0);

  bumpedDuringPut = false;
  assert.equal(await writeSitemap({ DB: db, STAGING: racingR2 } as never), false);
  assert.equal(r2.objects.size, 0);
});

test('attempt-specific keys and pointer CAS: failed concurrent upload never deletes a committed snapshot', async () => {
  const db = world();
  const r2 = bucket();

  // Attempt 1 commits cleanly.
  await loadPhotosExportBody({ DB: db, STAGING: r2 } as never);
  const committedKey = stateVal(db, 'photos_r2_key')!;
  assert.ok(r2.objects.has(committedKey));

  // Attempt 2 misses (e.g. raced before commit), uploads its own attempt key, and its DB.batch rejects.
  const failingBatchDb = {
    prepare: db.prepare,
    async batch() { throw new Error('D1 batch failed'); },
  };
  await loadPhotosExportBody(
    { DB: failingBatchDb, STAGING: r2 } as never,
    undefined,
    { gen: '1', rev: '0', token: '1-0', r2Key: null },
  );
  // Attempt 2 cleaned up ONLY its own attempt key; Attempt 1's committed object is still intact.
  assert.equal(r2.objects.has(committedKey), true);
  assert.equal(r2.objects.size, 1);
});

test('invalidateExports with maxGen preserves a clean snapshot already built in the new generation', async () => {
  const db = world();
  const r2 = bucket();
  await refreshExports({ DB: db, STAGING: r2 } as never, quiet);

  // Takedown bumps export_gen to 2; before invalidateExports runs, a request builds a clean gen-2 snapshot.
  db.sql.exec(`UPDATE photos SET status = 'hidden' WHERE id = 'p1'; ${EXPORT_GEN_SQL};`);
  await loadPhotosExportBody({ DB: db, STAGING: r2 } as never);
  const cleanGen2Key = stateVal(db, 'photos_r2_key')!;
  assert.ok(cleanGen2Key.startsWith(photosExportPrefix('2', '1')));

  await invalidateExports({ DB: db, STAGING: r2 } as never, true, '2');
  assert.equal(r2.objects.has(cleanGen2Key), true, 'clean gen-2 snapshot must not be deleted by gen-2 takedown');
  assert.equal(stateVal(db, 'photos_r2_key'), cleanGen2Key);
});

test('failed sitemap R2 delete is recorded and retried by hideCopies; failed sitemap edge purge is queued', async () => {
  const db = world();
  const r2 = bucket();
  await refreshExports({ DB: db, STAGING: r2 } as never, quiet);
  const activeSitemap = stateVal(db, 'sitemap_r2_key')!;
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
  const env = { DB: db, STAGING: flakyR2, PANORAMAX_TOKEN: 't', CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 'c' } as never;

  // First attempt: hides photo, STAGING R2 delete fails -> recorded as 'exports'
  // (not 'pictures', so public main-photo replacement is not blocked), sitemap_dirty stays '1'.
  const f1 = await hideCopies(env, 'p1', fetcher);
  assert.ok(f1.includes('exports'));
  assert.equal(f1.includes('pictures'), false);
  assert.equal(r2.objects.has(activeSitemap), true);
  assert.equal(stateVal(db, 'sitemap_dirty'), '1');

  // Retry (now hid === false): R2 delete succeeds, edge purge fails -> sitemap_dirty clears
  // AND /sitemap.xml is queued in purge_queue for drainPurgeQueue.
  failDelete = false;
  failPurge = true;
  purges.length = 0;
  const f2 = await hideCopies(env, 'p1', fetcher);
  assert.deepEqual(f2, ['purge']);
  assert.equal(r2.objects.has(activeSitemap), false);
  assert.ok(purges[0].includes(`${SITE}/sitemap.xml`));
  assert.equal(stateVal(db, 'sitemap_dirty'), '0');
  const queued = (db.sql.prepare(`SELECT url FROM purge_queue ORDER BY url`).all() as { url: string }[]).map((r) => r.url);
  assert.deepEqual(queued, [`${SITE}/sitemap.xml`]);
});

test('failed superseded snapshot deletions stay queued in export_stale:<key> until R2 recovers', async () => {
  const db = world();
  const r2 = bucket();
  await refreshExports({ DB: db, STAGING: r2 } as never, quiet);
  const oldSitemap = stateVal(db, 'sitemap_r2_key')!;
  assert.equal(r2.objects.has(oldSitemap), true);

  let failDelete = true;
  const flakyR2 = {
    ...r2,
    async delete(keys: string | string[]) {
      if (failDelete) throw new Error('R2 delete failed');
      await r2.delete(keys);
    },
  };
  const env = { DB: db, STAGING: flakyR2, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 't' } as never;
  const fetcher = async () => new Response('{}');

  db.sql.exec(`UPDATE photos SET status = 'hidden' WHERE id = 'p1'; ${EXPORT_GEN_SQL};`);
  // Clean rebuild succeeds while R2 delete is still failing -> old key is recorded atomically in the commit batch.
  assert.deepEqual(await refreshExports(env, quiet, fetcher), { photos: true, sitemap: true });
  assert.equal(r2.objects.has(oldSitemap), true, 'old object still exists until R2 delete recovers');
  assert.ok(db.sql.prepare(`SELECT key FROM import_state WHERE key = ?`).get(STALE_KEY_PREFIX + oldSitemap));

  // Once R2 recovers, the next hourly refresh deletes the queued stale keys.
  failDelete = false;
  await refreshExports(env, quiet, fetcher);
  assert.equal(r2.objects.has(oldSitemap), false);
  assert.equal(db.sql.prepare(`SELECT key FROM import_state WHERE key = ?`).get(STALE_KEY_PREFIX + oldSitemap), undefined);
});

test('credit edit bumps export_gen atomically so photos.json rebuilds even after author_tag_old clears', async () => {
  const db = world();
  const r2 = bucket();
  await refreshExports({ DB: db, STAGING: r2 } as never, quiet);

  const res = await changeCredit(db as never, 'u1', 'Novo Nome', new Date('2026-12-13T10:00:00Z'));
  assert.deepEqual(res, { credit: 'Novo Nome' });
  db.sql.exec(`UPDATE photos SET author_tag_old = NULL WHERE id = 'p1'`);

  const ran = await refreshExports({ DB: db, STAGING: r2 } as never, quiet);
  assert.equal(ran.photos, true);
  const latestKey = stateVal(db, 'photos_r2_key')!;
  const body = JSON.parse(r2.objects.get(latestKey)!.body) as { photos: { credit: string }[] };
  assert.equal(body.photos[0].credit, 'Novo Nome');
});
