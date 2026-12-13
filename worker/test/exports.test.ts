// R2-backed precomputed exports (/api/v1/photos.json and /sitemap.xml):
// verifies fingerprint-gated cron builds, zero-D1-read serving from R2, and
// immediate invalidation on takedown.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import worker from '../src/index.ts';
import {
  EXPORT_GEN_SQL, PHOTOS_EXPORT_KEY, PHOTOS_FINGERPRINT_SQL, SITEMAP_KEY,
  invalidateExports, loadPhotosExportBody, loadSitemapXml, refreshExports, writePhotosExport, writeSitemap,
} from '../src/exports.ts';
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

  // First run: both missing, both built.
  assert.deepEqual(await refreshExports(env, quiet, fetcher), { photos: true, sitemap: true });
  assert.equal(r2.puts(), 2);
  assert.deepEqual(purges, [[`${SITE}/api/v1/photos.json`, `${SITE}/sitemap.xml`]]);

  // Quiet hour with no changes: neither rebuilt.
  purges.length = 0;
  assert.deepEqual(await refreshExports(env, quiet, fetcher), { photos: false, sitemap: false });
  assert.equal(r2.puts(), 2);
  assert.deepEqual(purges, []);

  // A new published photo flips the O(1) counter + approved_at -> rebuilds photos.json only.
  db.sql.exec(`
    INSERT INTO photos (id, station_id, uploader_id, panoramax_set, panoramax_id, credit, status, approved_by, approved_at, created_at)
    VALUES ('p2', 'EDP-LSB-00001', 'u1', 's1', 'pano-2', 'Ana', 'published', 'u1', '2026-12-03T00:00:00Z', '2026-12-03T00:00:00Z');
  `);
  assert.deepEqual(await refreshExports(env, quiet, fetcher), { photos: true, sitemap: false });
  assert.equal((JSON.parse(r2.objects.get(PHOTOS_EXPORT_KEY)!.body) as { count: number }).count, 2);
  assert.deepEqual(purges, [[`${SITE}/api/v1/photos.json`]]);

  // FORCED_HOUR rebuilds both.
  purges.length = 0;
  assert.deepEqual(await refreshExports(env, forced, fetcher), { photos: true, sitemap: true });
  assert.deepEqual(purges, [[`${SITE}/api/v1/photos.json`, `${SITE}/sitemap.xml`]]);
});

test('/api/v1/photos.json and /sitemap.xml serve from R2 with zero D1 reads, and rebuild after invalidateExports', async () => {
  const db = world();
  const r2 = bucket();
  await refreshExports({ DB: db, PICTURES: r2 } as never, quiet);

  // Poison DB to prove neither route touches D1 while R2 holds the snapshots.
  const noDb = { prepare() { throw new Error('unexpected D1 query'); } };
  const pRes = await worker.fetch(new Request(`${SITE}/api/v1/photos.json`), { DB: noDb, PICTURES: r2 } as never, { waitUntil() {} } as never);
  assert.equal(pRes.status, 200);
  assert.equal((await pRes.json() as { count: number }).count, 1);

  const sRes = await worker.fetch(new Request(`${SITE}/sitemap.xml`), { DB: noDb, PICTURES: r2 } as never, { waitUntil() {} } as never);
  assert.equal(sRes.status, 200);
  assert.match(await sRes.text(), /\/p\/p1</);

  // Takedown deletes R2 snapshots; next request rebuilds cleanly from D1 and stores back.
  db.sql.exec(`UPDATE photos SET status = 'hidden' WHERE id = 'p1'`);
  await invalidateExports({ DB: db, PICTURES: r2 } as never, true);
  assert.equal(r2.objects.has(PHOTOS_EXPORT_KEY), false);
  assert.equal(r2.objects.has(SITEMAP_KEY), false);

  const pAfter = await worker.fetch(new Request(`${SITE}/api/v1/photos.json`), { DB: db, PICTURES: r2 } as never, { waitUntil(p: Promise<unknown>) { void p; } } as never);
  assert.equal((await pAfter.json() as { count: number }).count, 0);
  const sAfter = await worker.fetch(new Request(`${SITE}/sitemap.xml`), { DB: db, PICTURES: r2 } as never, { waitUntil(p: Promise<unknown>) { void p; } } as never);
  assert.doesNotMatch(await sAfter.text(), /\/p\/p1</);
});

test('export_gen prevents stale snapshot builds from restoring hidden records and triggers refresh after relocation/alias', async () => {
  const db = world();
  const r2 = bucket();
  await refreshExports({ DB: db, PICTURES: r2 } as never, quiet);

  // Bumping export_gen (as relocatePhotos and confirmRedrawn do) triggers photos.json rebuild.
  db.sql.exec(EXPORT_GEN_SQL);
  assert.deepEqual(await refreshExports({ DB: db, PICTURES: r2 } as never, quiet), { photos: true, sitemap: false });

  // Simulate a takedown bumping export_gen while r2.put is in flight:
  // safePutSnapshot deletes the just-written stale object immediately.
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
  assert.equal(r2.objects.has(PHOTOS_EXPORT_KEY), false, 'stale photos.json must not remain in R2');

  bumpedDuringPut = false;
  await loadSitemapXml({ DB: db, PICTURES: racingR2 } as never);
  assert.equal(r2.objects.has(SITEMAP_KEY), false, 'stale sitemap.xml must not remain in R2');

  // Same protection on cron writers.
  bumpedDuringPut = false;
  await writePhotosExport({ DB: db, PICTURES: racingR2 } as never);
  assert.equal(r2.objects.has(PHOTOS_EXPORT_KEY), false);

  bumpedDuringPut = false;
  await writeSitemap({ DB: db, PICTURES: racingR2 } as never);
  assert.equal(r2.objects.has(SITEMAP_KEY), false);
});

test('failed sitemap R2 delete is recorded by hideCopies and retried even when hid is false', async () => {
  const db = world();
  const r2 = bucket();
  await refreshExports({ DB: db, PICTURES: r2 } as never, quiet);
  assert.equal(r2.objects.has(SITEMAP_KEY), true);

  let failDelete = true;
  const flakyR2 = {
    ...r2,
    async delete(keys: string | string[]) {
      if (failDelete) throw new Error('R2 delete failed');
      await r2.delete(keys);
    },
  };
  const purges: string[][] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    if (url.includes('/purge_cache')) purges.push(JSON.parse(String(init!.body)).files);
    return new Response('{}');
  };
  const env = { DB: db, PICTURES: flakyR2, PANORAMAX_TOKEN: 't', CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 'c' } as never;

  // First attempt: hides photo, R2 delete fails -> recorded in `failed`, sitemap_dirty stays '1'.
  const f1 = await hideCopies(env, 'p1', fetcher);
  assert.ok(f1.includes('pictures'));
  assert.equal(r2.objects.has(SITEMAP_KEY), true);
  assert.equal((db.sql.prepare(`SELECT value FROM import_state WHERE key = 'sitemap_dirty'`).get() as { value: string }).value, '1');

  // Retry (now hid === false): still deletes SITEMAP_KEY and purges /sitemap.xml, then clears sitemap_dirty.
  failDelete = false;
  purges.length = 0;
  const f2 = await hideCopies(env, 'p1', fetcher);
  assert.deepEqual(f2, []);
  assert.equal(r2.objects.has(SITEMAP_KEY), false);
  assert.ok(purges[0].includes(`${SITE}/sitemap.xml`));
  assert.equal((db.sql.prepare(`SELECT value FROM import_state WHERE key = 'sitemap_dirty'`).get() as { value: string }).value, '0');
});
