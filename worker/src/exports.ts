// R2-backed precomputed exports for /api/v1/photos.json and /sitemap.xml.
//
// Both endpoints scan whole tables (photos, stations, locations, evses), so
// rebuilding them per Cloudflare PoP via Cache API alone multiplies D1 reads
// across crawlers and approvals. Instead, the hourly cron stores snapshots in
// R2 under `_internal/` and requests serve them from Cache API -> R2 (0 D1
// reads), falling back to D1 only when the R2 object is absent (tests, first
// deploy, or right after a takedown deleted it).
import { listActiveLocations, listStations, type Env } from './data.ts';
import { exportPhotos } from './photoapi.ts';
import { listSitemapPhotos } from './photopage.ts';
import { PHOTOS_EXPORT, SITEMAP } from './placecache.ts';
import { purgeUrls, type PublishEnv } from './publish.ts';
import { FORCED_HOUR, type SitesEnv } from './sites.ts';
import { sitemapXml } from './sitemap.ts';

export const PHOTOS_EXPORT_KEY = '_internal/export/photos.json';
export const SITEMAP_KEY = '_internal/sitemap.xml';
const EXPORT_TTL = 86400;
const EXPORT_VERSION = 1;

// Bumped atomically on takedown (takedown.ts), gallery relocation (relocate.ts)
// and location alias (locationaliases.ts) so:
// 1. PHOTOS_FINGERPRINT_SQL notices location_id and panoramax_id changes;
// 2. snapshot writers check export_gen before and after r2.put, preventing an
//    in-flight build from restoring records hidden by a concurrent takedown.
export const EXPORT_GEN_SQL =
  `INSERT INTO import_state (key, value) VALUES ('export_gen', '1')
     ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`;

export const SITEMAP_DIRTY_SQL =
  `INSERT INTO import_state (key, value) VALUES ('sitemap_dirty', '1')
     ON CONFLICT (key) DO UPDATE SET value = '1'`;

// Every term reads a single PK or index entry (never a full table scan):
//   count     O(1) published-photo counter maintained by triggers (0039)
//   gen       monotonic counter for takedowns, relocations and location aliases
//   approved  newest approval or refusal decision
//   published newest main-photo publication
//   lost      newest lost main photo
//   alias     newest station alias/merge
//   moved     newest moderator move
//   credit    newest pending Panoramax author-tag swap
//   hidden    currently hidden photos
export const PHOTOS_FINGERPRINT_SQL = `
SELECT (SELECT value FROM import_state WHERE key = 'published_photos') AS count,
       (SELECT value FROM import_state WHERE key = 'export_gen') AS gen,
       (SELECT MAX(approved_at) FROM photos WHERE approved_at IS NOT NULL) AS approved,
       (SELECT MAX(published_at) FROM selections WHERE published_at IS NOT NULL) AS published,
       (SELECT MAX(lost_at) FROM selections WHERE lost_at IS NOT NULL) AS lost,
       (SELECT MAX(rowid) FROM station_aliases) AS alias,
       (SELECT MAX(moved_at) FROM photo_moves) AS moved,
       (SELECT MAX(created_at) FROM photos WHERE author_tag_old IS NOT NULL) AS credit,
       (SELECT COUNT(*) FROM photos WHERE status = 'hidden') AS hidden`;

const fingerprintOf = (row: unknown) => JSON.stringify([EXPORT_VERSION, ...Object.values((row ?? {}) as object)]);
const r2Of = (env: SitesEnv) => env.PICTURES as Partial<R2Bucket> | undefined;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export async function readExportGen(db: D1Database): Promise<string> {
  const row = await db.prepare(`SELECT value FROM import_state WHERE key = 'export_gen'`).first<{ value: string }>();
  return row?.value ?? '0';
}

export async function isSitemapDirty(db: D1Database): Promise<boolean> {
  const row = await db.prepare(`SELECT value FROM import_state WHERE key = 'sitemap_dirty'`).first<{ value: string }>();
  return row?.value === '1';
}

export async function clearSitemapDirty(db: D1Database, expectedGen: string): Promise<void> {
  await db.prepare(
    `UPDATE import_state SET value = '0'
      WHERE key = 'sitemap_dirty'
        AND EXISTS (SELECT 1 FROM import_state g WHERE g.key = 'export_gen' AND g.value = ?)`,
  ).bind(expectedGen).run();
}

// Writes a snapshot to R2 only if export_gen did not change while it was built
// or while r2.put was in flight. If a concurrent takedown bumped export_gen
// during r2.put, the just-written stale object is deleted immediately.
async function safePutSnapshot(
  env: SitesEnv, key: string, body: string, genBefore: string,
  options: { httpMetadata: R2HTTPMetadata; customMetadata?: Record<string, string> },
): Promise<boolean> {
  const r2 = r2Of(env);
  if (typeof r2?.put !== 'function') return false;
  if ((await readExportGen(env.DB)) !== genBefore) return false;
  await r2.put(key, body, options);
  if ((await readExportGen(env.DB)) !== genBefore) {
    if (typeof r2.delete === 'function') await r2.delete(key).catch(() => {});
    return false;
  }
  return true;
}

async function buildPhotosExport(env: Env): Promise<{ body: string; fingerprint: string; gen: string }> {
  // Read export_gen and the fingerprint BEFORE exporting rows so any concurrent
  // takedown or edit leaves a newer gen/fingerprint in D1.
  const mark = await env.DB.prepare(PHOTOS_FINGERPRINT_SQL).first<{ gen?: string | null }>();
  const exported = await exportPhotos(env);
  return {
    body: JSON.stringify(exported),
    fingerprint: fingerprintOf(mark),
    gen: mark?.gen ?? '0',
  };
}

async function buildSitemap(env: Env): Promise<{ xml: string; gen: string }> {
  const gen = await readExportGen(env.DB);
  const [stations, locations, photos] = await Promise.all([
    listStations(env),
    listActiveLocations(env),
    listSitemapPhotos(env),
  ]);
  return { xml: sitemapXml(stations, locations, photos), gen };
}

// Writes _internal/export/photos.json to R2 with its fingerprint metadata.
export async function writePhotosExport(env: SitesEnv): Promise<string> {
  const { body, fingerprint, gen } = await buildPhotosExport(env);
  await safePutSnapshot(env, PHOTOS_EXPORT_KEY, body, gen, {
    httpMetadata: { contentType: 'application/json; charset=utf-8', cacheControl: `public, max-age=${EXPORT_TTL}` },
    customMetadata: { fingerprint, gen },
  });
  return body;
}

// Writes _internal/sitemap.xml to R2 and clears sitemap_dirty when stored cleanly.
export async function writeSitemap(env: SitesEnv): Promise<string> {
  const { xml, gen } = await buildSitemap(env);
  const stored = await safePutSnapshot(env, SITEMAP_KEY, xml, gen, {
    httpMetadata: { contentType: 'application/xml; charset=utf-8', cacheControl: `public, max-age=${EXPORT_TTL}` },
    customMetadata: { gen },
  });
  if (stored) await clearSitemapDirty(env.DB, gen).catch(() => {});
  return xml;
}

// Hourly cron task (runs alongside refreshSites):
// - rebuilds photos.json only when its fingerprint changed, missing, or at FORCED_HOUR;
// - rebuilds sitemap.xml once a day at FORCED_HOUR, when missing, or when sitemap_dirty = '1'.
export async function refreshExports(
  env: SitesEnv & PublishEnv, at: Date, fetcher: Fetch = fetch,
): Promise<{ photos: boolean; sitemap: boolean }> {
  const r2 = r2Of(env);
  if (typeof r2?.head !== 'function' || typeof r2?.put !== 'function') return { photos: false, sitemap: false };
  const forced = at.getUTCHours() === FORCED_HOUR;
  const [photosMeta, sitemapMeta, dirty] = await Promise.all([
    r2.head(PHOTOS_EXPORT_KEY),
    r2.head(SITEMAP_KEY),
    isSitemapDirty(env.DB),
  ]);
  let photosRebuilt = false;
  if (forced || !photosMeta?.customMetadata?.fingerprint) {
    await writePhotosExport(env);
    photosRebuilt = true;
  } else {
    const current = fingerprintOf(await env.DB.prepare(PHOTOS_FINGERPRINT_SQL).first());
    if (photosMeta.customMetadata.fingerprint !== current) {
      await writePhotosExport(env);
      photosRebuilt = true;
    }
  }
  let sitemapRebuilt = false;
  if (forced || !sitemapMeta || dirty) {
    await writeSitemap(env);
    sitemapRebuilt = true;
  }
  const toPurge = [
    ...(photosRebuilt ? [PHOTOS_EXPORT] : []),
    ...(sitemapRebuilt ? [SITEMAP] : []),
  ];
  if (toPurge.length) await purgeUrls(env, toPurge, fetcher).catch(() => false);
  return { photos: photosRebuilt, sitemap: sitemapRebuilt };
}

// Called on takedown (src/takedown.ts): deletes the precomputed R2 objects so
// a hidden or removed photo disappears immediately across every data centre.
// Propagates R2 errors so hideCopies records the failure and retries.
export async function invalidateExports(env: SitesEnv, includeSitemap: boolean): Promise<void> {
  const r2 = r2Of(env);
  if (typeof r2?.delete !== 'function') return;
  const keys = includeSitemap ? [PHOTOS_EXPORT_KEY, SITEMAP_KEY] : [PHOTOS_EXPORT_KEY];
  await r2.delete(keys);
}

// Reads the cached body from R2 when available, or builds from D1 and stores
// it back in R2 (guarded by export_gen) so subsequent PoPs read R2 instead of D1.
export async function loadPhotosExportBody(env: SitesEnv, ctx?: ExecutionContext): Promise<string> {
  const r2 = r2Of(env);
  if (typeof r2?.get === 'function') {
    const obj = await r2.get(PHOTOS_EXPORT_KEY).catch(() => null);
    if (obj) return obj.text();
  }
  const { body, fingerprint, gen } = await buildPhotosExport(env);
  if (typeof r2?.put === 'function') {
    const store = safePutSnapshot(env, PHOTOS_EXPORT_KEY, body, gen, {
      httpMetadata: { contentType: 'application/json; charset=utf-8', cacheControl: `public, max-age=${EXPORT_TTL}` },
      customMetadata: { fingerprint, gen },
    }).catch(() => false);
    if (ctx?.waitUntil) ctx.waitUntil(store);
    else await store;
  }
  return body;
}

export async function loadSitemapXml(env: SitesEnv, ctx?: ExecutionContext): Promise<string> {
  const r2 = r2Of(env);
  if (typeof r2?.get === 'function') {
    const obj = await r2.get(SITEMAP_KEY).catch(() => null);
    if (obj) return obj.text();
  }
  const { xml, gen } = await buildSitemap(env);
  if (typeof r2?.put === 'function') {
    const store = safePutSnapshot(env, SITEMAP_KEY, xml, gen, {
      httpMetadata: { contentType: 'application/xml; charset=utf-8', cacheControl: `public, max-age=${EXPORT_TTL}` },
      customMetadata: { gen },
    }).then((ok) => (ok ? clearSitemapDirty(env.DB, gen).catch(() => {}) : undefined)).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(store);
    else await store;
  }
  return xml;
}
