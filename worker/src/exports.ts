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

// Every term reads a single PK or index entry (never a full table scan):
//   count     O(1) published-photo counter maintained by triggers (0039)
//   approved  newest approval or refusal decision
//   published newest main-photo publication
//   lost      newest lost main photo
//   alias     newest station alias/merge
//   moved     newest moderator move
//   credit    newest pending Panoramax author-tag swap
//   hidden    currently hidden photos
export const PHOTOS_FINGERPRINT_SQL = `
SELECT (SELECT value FROM import_state WHERE key = 'published_photos') AS count,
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

async function buildPhotosExport(env: Env): Promise<{ body: string; fingerprint: string }> {
  // Read the fingerprint BEFORE exporting rows so any concurrent change leaves
  // a newer fingerprint in D1 and is picked up on the next hourly cron run.
  const mark = await env.DB.prepare(PHOTOS_FINGERPRINT_SQL).first();
  const exported = await exportPhotos(env);
  return {
    body: JSON.stringify(exported),
    fingerprint: fingerprintOf(mark),
  };
}

async function buildSitemap(env: Env): Promise<string> {
  const [stations, locations, photos] = await Promise.all([
    listStations(env),
    listActiveLocations(env),
    listSitemapPhotos(env),
  ]);
  return sitemapXml(stations, locations, photos);
}

// Writes _internal/export/photos.json to R2 with its fingerprint metadata.
export async function writePhotosExport(env: SitesEnv): Promise<string> {
  const { body, fingerprint } = await buildPhotosExport(env);
  const r2 = r2Of(env);
  if (typeof r2?.put === 'function') {
    await r2.put(PHOTOS_EXPORT_KEY, body, {
      httpMetadata: { contentType: 'application/json; charset=utf-8', cacheControl: `public, max-age=${EXPORT_TTL}` },
      customMetadata: { fingerprint },
    });
  }
  return body;
}

// Writes _internal/sitemap.xml to R2.
export async function writeSitemap(env: SitesEnv): Promise<string> {
  const xml = await buildSitemap(env);
  const r2 = r2Of(env);
  if (typeof r2?.put === 'function') {
    await r2.put(SITEMAP_KEY, xml, {
      httpMetadata: { contentType: 'application/xml; charset=utf-8', cacheControl: `public, max-age=${EXPORT_TTL}` },
    });
  }
  return xml;
}

// Hourly cron task (runs alongside refreshSites):
// - rebuilds photos.json only when its fingerprint changed, missing, or at FORCED_HOUR;
// - rebuilds sitemap.xml once a day at FORCED_HOUR or when missing (e.g. after a takedown).
export async function refreshExports(
  env: SitesEnv & PublishEnv, at: Date, fetcher: Fetch = fetch,
): Promise<{ photos: boolean; sitemap: boolean }> {
  const r2 = r2Of(env);
  if (typeof r2?.head !== 'function' || typeof r2?.put !== 'function') return { photos: false, sitemap: false };
  const forced = at.getUTCHours() === FORCED_HOUR;
  const [photosMeta, sitemapMeta] = await Promise.all([
    r2.head(PHOTOS_EXPORT_KEY),
    r2.head(SITEMAP_KEY),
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
  if (forced || !sitemapMeta) {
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
export async function invalidateExports(env: SitesEnv, includeSitemap: boolean): Promise<void> {
  const r2 = r2Of(env);
  if (typeof r2?.delete !== 'function') return;
  const keys = includeSitemap ? [PHOTOS_EXPORT_KEY, SITEMAP_KEY] : [PHOTOS_EXPORT_KEY];
  await r2.delete(keys).catch(() => {});
}

// Reads the cached body from R2 when available, or builds from D1 and stores
// it back in R2 so subsequent PoPs read R2 instead of D1.
export async function loadPhotosExportBody(env: SitesEnv, ctx?: ExecutionContext): Promise<string> {
  const r2 = r2Of(env);
  if (typeof r2?.get === 'function') {
    const obj = await r2.get(PHOTOS_EXPORT_KEY).catch(() => null);
    if (obj) return obj.text();
  }
  const { body, fingerprint } = await buildPhotosExport(env);
  if (typeof r2?.put === 'function') {
    const store = r2.put(PHOTOS_EXPORT_KEY, body, {
      httpMetadata: { contentType: 'application/json; charset=utf-8', cacheControl: `public, max-age=${EXPORT_TTL}` },
      customMetadata: { fingerprint },
    }).catch(() => {});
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
  const xml = await buildSitemap(env);
  if (typeof r2?.put === 'function') {
    const store = r2.put(SITEMAP_KEY, xml, {
      httpMetadata: { contentType: 'application/xml; charset=utf-8', cacheControl: `public, max-age=${EXPORT_TTL}` },
    }).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(store);
    else await store;
  }
  return xml;
}
