// R2-backed precomputed exports for /api/v1/photos.json and /sitemap.xml.
//
// Both endpoints scan whole tables (photos, stations, locations, evses), so
// rebuilding them per Cloudflare PoP via Cache API alone multiplies D1 reads
// across crawlers and approvals. Instead, the hourly cron stores generation-
// keyed snapshots in the PRIVATE `pictures-staging` R2 bucket (`STAGING`, no
// public domain or CDN Cache Rule) under `_internal/` and requests serve them
// from Cache API -> STAGING R2 (1 PK lookup in import_state, 0 table scans),
// falling back to D1 only when the active generation's R2 object is absent.
//
// Every upload attempt uses its own unique object key `<prefix><gen>-<rev>-<id>`
// and commits via compare-and-set on `(export_gen, rev, active_r2_key)` so:
// - a failed upload attempt can NEVER delete another attempt's committed object;
// - an in-flight R2 put or Cache API put from an older generation can NEVER
//   become readable after a concurrent takedown bumps export_gen;
// - displaced keys are recorded atomically in the same D1 batch under
//   `export_stale:<key>` and removed once R2 confirms deletion.
import { listActiveLocations, listStations, type Env } from './data.ts';
import { exportPhotos } from './photoapi.ts';
import { listSitemapPhotos } from './photopage.ts';
import { PHOTOS_EXPORT, SITEMAP } from './placecache.ts';
import { purgeUrls, queuePurge, type PublishEnv } from './publish.ts';
import { FORCED_HOUR } from './sites.ts';
import { sitemapXml } from './sitemap.ts';

export interface ExportsEnv extends Env {
  STAGING?: unknown;
}

const EXPORT_TTL = 86400;
const EXPORT_VERSION = 1;
// One import_state row per obsolete R2 key (`export_stale:<r2Key>`) so concurrent
// record/remove operations never overwrite each other. Range end `;` is ASCII ':' + 1.
export const STALE_KEY_PREFIX = 'export_stale:';
const STALE_KEY_END = 'export_stale;';

export const photosExportPrefix = (gen: string, rev: string) => `_internal/export/photos.${gen}-${rev}-`;
export const sitemapPrefix = (gen: string, rev: string) => `_internal/sitemap.${gen}-${rev}-`;

function newAttemptKey(kind: 'photos' | 'sitemap', gen: string, rev: string): string {
  const id = crypto.randomUUID().slice(0, 8);
  return kind === 'photos'
    ? `${photosExportPrefix(gen, rev)}${id}.json`
    : `${sitemapPrefix(gen, rev)}${id}.xml`;
}

function keyGen(key: string): number | null {
  const m = key.match(/^_internal\/(?:export\/photos|sitemap)\.(\d+)-/);
  return m ? Number(m[1]) : null;
}

// Bumped atomically on takedown (takedown.ts), gallery relocation (relocate.ts),
// credit edit (credit.ts) and location alias (locationaliases.ts) so:
// 1. PHOTOS_FINGERPRINT_SQL notices credit, location_id and panoramax_id changes;
// 2. active R2 and Cache API keys advance immediately, preventing any
//    in-flight build from exposing records hidden by a concurrent takedown.
export const EXPORT_GEN_SQL =
  `INSERT INTO import_state (key, value) VALUES ('export_gen', '1')
     ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`;

// Conditional variant for batches where the preceding statement may modify 0 rows.
export const EXPORT_GEN_IF_CHANGED_SQL =
  `INSERT INTO import_state (key, value)
    SELECT 'export_gen', '1' WHERE changes() > 0
        ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`;

export const SITEMAP_DIRTY_SQL =
  `INSERT INTO import_state (key, value) VALUES ('sitemap_dirty', '1')
     ON CONFLICT (key) DO UPDATE SET value = '1'`;

// Every term reads a single PK or index entry (never a full table scan):
//   count     O(1) published-photo counter maintained by triggers (0039)
//   gen       monotonic counter for takedowns, relocations, credit edits and location aliases
//   feed      latest applied NAP/OSM feed timestamp (station metadata/coordinate changes)
//   applied   latest stations-only import marker (when location feed was rejected)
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
       (SELECT value FROM import_state WHERE key = 'generated_at') AS feed,
       (SELECT value FROM import_state WHERE key = 'stations_applied') AS applied,
       (SELECT MAX(approved_at) FROM photos WHERE approved_at IS NOT NULL) AS approved,
       (SELECT MAX(published_at) FROM selections WHERE published_at IS NOT NULL) AS published,
       (SELECT MAX(lost_at) FROM selections WHERE lost_at IS NOT NULL) AS lost,
       (SELECT MAX(rowid) FROM station_aliases) AS alias,
       (SELECT MAX(moved_at) FROM photo_moves) AS moved,
       (SELECT MAX(created_at) FROM photos WHERE author_tag_old IS NOT NULL) AS credit,
       (SELECT COUNT(*) FROM photos WHERE status = 'hidden') AS hidden`;

const fingerprintOf = (row: unknown) => JSON.stringify([EXPORT_VERSION, ...Object.values((row ?? {}) as object)]);
const r2Of = (env: ExportsEnv) => env.STAGING as Partial<R2Bucket> | undefined;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface ExportToken {
  gen: string;
  rev: string;
  token: string;
  r2Key: string | null;
}

interface ExportState {
  gen: string;
  photosRev: string;
  sitemapRev: string;
  photosR2Key: string | null;
  sitemapR2Key: string | null;
  sitemapDirty: boolean;
}

async function readExportState(db: D1Database): Promise<ExportState> {
  const { results } = await db.prepare(
    `SELECT key, value FROM import_state
      WHERE key IN ('export_gen', 'photos_rev', 'sitemap_rev', 'photos_r2_key', 'sitemap_r2_key', 'sitemap_dirty')`,
  ).all<{ key: string; value: string }>();
  const map = new Map(results.map((r) => [r.key, r.value]));
  return {
    gen: map.get('export_gen') ?? '0',
    photosRev: map.get('photos_rev') ?? '0',
    sitemapRev: map.get('sitemap_rev') ?? '0',
    photosR2Key: map.get('photos_r2_key') || null,
    sitemapR2Key: map.get('sitemap_r2_key') || null,
    sitemapDirty: map.get('sitemap_dirty') === '1',
  };
}

async function listStaleKeys(db: D1Database): Promise<string[]> {
  const { results } = await db.prepare(
    `SELECT key FROM import_state WHERE key >= ?1 AND key < ?2`,
  ).bind(STALE_KEY_PREFIX, STALE_KEY_END).all<{ key: string }>();
  return results.map((r) => r.key.slice(STALE_KEY_PREFIX.length)).filter((k) => k.length > 0);
}

async function recordStaleKey(db: D1Database, key: string): Promise<void> {
  await db.prepare(`INSERT OR IGNORE INTO import_state (key, value) VALUES (?, '1')`)
    .bind(STALE_KEY_PREFIX + key).run();
}

async function removeStaleKeys(db: D1Database, keys: string[]): Promise<void> {
  if (!keys.length) return;
  await db.batch(keys.map((k) => db.prepare(`DELETE FROM import_state WHERE key = ?`).bind(STALE_KEY_PREFIX + k)));
}

export async function readExportGen(db: D1Database): Promise<string> {
  const row = await db.prepare(`SELECT value FROM import_state WHERE key = 'export_gen'`).first<{ value: string }>();
  return row?.value ?? '0';
}

export async function readPhotosToken(db: D1Database): Promise<ExportToken> {
  const s = await readExportState(db);
  return { gen: s.gen, rev: s.photosRev, token: `${s.gen}-${s.photosRev}`, r2Key: s.photosR2Key };
}

export async function readSitemapToken(db: D1Database): Promise<ExportToken> {
  const s = await readExportState(db);
  return { gen: s.gen, rev: s.sitemapRev, token: `${s.gen}-${s.sitemapRev}`, r2Key: s.sitemapR2Key };
}

export async function isSitemapDirty(db: D1Database): Promise<boolean> {
  const row = await db.prepare(`SELECT value FROM import_state WHERE key = 'sitemap_dirty'`).first<{ value: string }>();
  return row?.value === '1';
}

export async function clearSitemapDirty(db: D1Database, expectedGen: string): Promise<void> {
  await db.prepare(
    `UPDATE import_state SET value = '0'
      WHERE key = 'sitemap_dirty'
        AND COALESCE((SELECT value FROM import_state WHERE key = 'export_gen'), '0') = ?`,
  ).bind(expectedGen).run();
}

// Writes an attempt-specific snapshot to STAGING R2 and atomically switches the
// active pointer (recording any displaced key in export_stale:<prevKey> inside
// the same transaction) only when (export_gen, rev, r2Key) still match.
async function safePutSnapshot(
  env: ExportsEnv,
  kind: 'photos' | 'sitemap',
  body: string,
  genBefore: string,
  curRev: string,
  nextRev: string,
  options: { httpMetadata: R2HTTPMetadata; customMetadata?: Record<string, string> },
): Promise<boolean> {
  const r2 = r2Of(env);
  if (typeof r2?.put !== 'function') return false;
  const before = await readExportState(env.DB);
  const actualRev = kind === 'photos' ? before.photosRev : before.sitemapRev;
  if (before.gen !== genBefore || actualRev !== curRev) return false;

  const key = newAttemptKey(kind, genBefore, nextRev);
  const prevKey = kind === 'photos' ? before.photosR2Key : before.sitemapR2Key;
  const revKey = kind === 'photos' ? 'photos_rev' : 'sitemap_rev';
  const r2KeyName = kind === 'photos' ? 'photos_r2_key' : 'sitemap_r2_key';

  await r2.put(key, body, options);

  // Compare-and-set on (export_gen, rev, current pointer) so a concurrent
  // request or cron commit can never silently orphan a displaced object.
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO import_state (key, value)
        SELECT ?1, ?2
         WHERE COALESCE((SELECT value FROM import_state WHERE key = 'export_gen'), '0') = ?3
           AND COALESCE((SELECT value FROM import_state WHERE key = ?4), '0') = ?5
           AND COALESCE((SELECT value FROM import_state WHERE key = ?1), '') = ?6
            ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).bind(r2KeyName, key, genBefore, revKey, curRev, prevKey ?? ''),
  ];
  const won = `EXISTS (SELECT 1 FROM import_state WHERE key = ?1 AND value = ?2)`;
  if (prevKey) {
    stmts.push(env.DB.prepare(
      `INSERT OR IGNORE INTO import_state (key, value)
        SELECT ?3, '1' WHERE ${won}`,
    ).bind(r2KeyName, key, STALE_KEY_PREFIX + prevKey));
  }
  if (kind === 'sitemap') {
    stmts.push(env.DB.prepare(
      `UPDATE import_state SET value = '0' WHERE key = 'sitemap_dirty' AND ${won}`,
    ).bind(r2KeyName, key));
  }
  if (nextRev !== curRev) {
    stmts.push(env.DB.prepare(
      `INSERT INTO import_state (key, value)
        SELECT ?3, ?4 WHERE ${won}
            ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).bind(r2KeyName, key, revKey, nextRev));
  }

  let results: { meta?: { changes?: number } }[];
  try {
    results = await env.DB.batch(stmts);
  } catch (err) {
    // D1 batch rolled back, so only our own attempt key needs cleanup.
    if (typeof r2.delete === 'function') {
      try { await r2.delete(key); } catch { await recordStaleKey(env.DB, key).catch(() => {}); }
    } else {
      await recordStaleKey(env.DB, key).catch(() => {});
    }
    throw err;
  }

  const committed = (results[0]?.meta?.changes ?? 0) > 0;
  if (!committed) {
    if (typeof r2.delete === 'function') {
      try { await r2.delete(key); } catch { await recordStaleKey(env.DB, key).catch(() => {}); }
    }
    return false;
  }
  if (prevKey && typeof r2.delete === 'function') {
    try {
      await r2.delete(prevKey);
      await removeStaleKeys(env.DB, [prevKey]).catch(() => {});
    } catch {
      // Already durably recorded in export_stale:<prevKey> by the commit batch.
    }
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

// Writes a new revision of photos.json to STAGING R2 with its fingerprint metadata.
export async function writePhotosExport(env: ExportsEnv): Promise<boolean> {
  const curRev = (await readExportState(env.DB)).photosRev;
  const nextRev = String(Number(curRev) + 1);
  const { body, fingerprint, gen } = await buildPhotosExport(env);
  return safePutSnapshot(env, 'photos', body, gen, curRev, nextRev, {
    httpMetadata: { contentType: 'application/json; charset=utf-8', cacheControl: `public, max-age=${EXPORT_TTL}` },
    customMetadata: { fingerprint, gen },
  });
}

// Writes a new revision of sitemap.xml to STAGING R2 and clears sitemap_dirty when stored cleanly.
export async function writeSitemap(env: ExportsEnv): Promise<boolean> {
  const curRev = (await readExportState(env.DB)).sitemapRev;
  const nextRev = String(Number(curRev) + 1);
  const { xml, gen } = await buildSitemap(env);
  return safePutSnapshot(env, 'sitemap', xml, gen, curRev, nextRev, {
    httpMetadata: { contentType: 'application/xml; charset=utf-8', cacheControl: `public, max-age=${EXPORT_TTL}` },
    customMetadata: { gen },
  });
}

// Hourly cron task (runs alongside refreshSites):
// - rebuilds photos.json only when its fingerprint changed, missing, or at FORCED_HOUR;
// - rebuilds sitemap.xml once a day at FORCED_HOUR, when missing, or when sitemap_dirty = '1';
// - retries deleting any obsolete snapshot keys recorded under `export_stale:*`.
// Each export runs under its own error boundary so a failure in one does not
// block refreshing or purging the other.
export async function refreshExports(
  env: ExportsEnv & PublishEnv, at: Date, fetcher: Fetch = fetch,
): Promise<{ photos: boolean; sitemap: boolean }> {
  const r2 = r2Of(env);
  if (typeof r2?.head !== 'function' || typeof r2?.put !== 'function') return { photos: false, sitemap: false };
  const forced = at.getUTCHours() === FORCED_HOUR;
  const state = await readExportState(env.DB);

  let photosRebuilt = false;
  try {
    const activePhotos = state.photosR2Key?.startsWith(photosExportPrefix(state.gen, state.photosRev))
      ? state.photosR2Key : null;
    const photosMeta = activePhotos ? await r2.head(activePhotos) : null;
    let needPhotos = forced || !photosMeta?.customMetadata?.fingerprint;
    if (!needPhotos) {
      const current = fingerprintOf(await env.DB.prepare(PHOTOS_FINGERPRINT_SQL).first());
      needPhotos = photosMeta!.customMetadata!.fingerprint !== current;
    }
    if (needPhotos) photosRebuilt = await writePhotosExport(env);
  } catch (err) {
    console.error('refreshExports photos failed:', err);
  }

  let sitemapRebuilt = false;
  try {
    const activeSitemap = state.sitemapR2Key?.startsWith(sitemapPrefix(state.gen, state.sitemapRev))
      ? state.sitemapR2Key : null;
    const sitemapMeta = activeSitemap ? await r2.head(activeSitemap) : null;
    if (forced || !sitemapMeta || state.sitemapDirty) {
      sitemapRebuilt = await writeSitemap(env);
    }
  } catch (err) {
    console.error('refreshExports sitemap failed:', err);
  }

  if (typeof r2.delete === 'function') {
    try {
      const stale = await listStaleKeys(env.DB);
      if (stale.length) {
        await r2.delete(stale);
        await removeStaleKeys(env.DB, stale);
      }
    } catch (err) {
      console.error('refreshExports stale cleanup failed:', err);
    }
  }

  const toPurge = [
    ...(photosRebuilt ? [PHOTOS_EXPORT] : []),
    ...(sitemapRebuilt ? [SITEMAP] : []),
  ];
  if (toPurge.length) {
    const purged = await purgeUrls(env, toPurge, fetcher).catch(() => false);
    if (!purged && env.CF_ZONE_ID && env.CF_CACHE_PURGE_TOKEN) {
      await queuePurge(env, toPurge, at).catch(() => {});
    }
  }
  return { photos: photosRebuilt, sitemap: sitemapRebuilt };
}

// Called on takedown (src/takedown.ts): deletes snapshots older than `maxGen`
// (leaving any clean snapshot already built in generation >= maxGen intact) and
// any queued obsolete keys, clearing pointers and stale rows in one D1 batch.
// Propagates R2 errors so hideCopies records the failure and retries cleanup.
export async function invalidateExports(
  env: ExportsEnv, includeSitemap: boolean, maxGen?: string,
): Promise<string[]> {
  const r2 = r2Of(env);
  if (typeof r2?.delete !== 'function') return [];
  const [state, staleKeys] = await Promise.all([readExportState(env.DB), listStaleKeys(env.DB)]);
  const cutoff = maxGen !== undefined ? Number(maxGen) : null;
  const shouldRetire = (k: string | null): k is string =>
    Boolean(k) && (cutoff === null || (keyGen(k!) ?? -1) < cutoff);

  const targets: { stateKey: string; r2Key: string }[] = [];
  if (shouldRetire(state.photosR2Key)) targets.push({ stateKey: 'photos_r2_key', r2Key: state.photosR2Key });
  if (includeSitemap && shouldRetire(state.sitemapR2Key)) targets.push({ stateKey: 'sitemap_r2_key', r2Key: state.sitemapR2Key });
  const keysToDelete = [...new Set([...targets.map((t) => t.r2Key), ...staleKeys])];
  if (!keysToDelete.length) return [];

  await r2.delete(keysToDelete);
  const cleanupStmts: D1PreparedStatement[] = [
    ...targets.map((t) =>
      env.DB.prepare(`DELETE FROM import_state WHERE key = ?1 AND value = ?2`).bind(t.stateKey, t.r2Key),
    ),
    ...staleKeys.map((k) =>
      env.DB.prepare(`DELETE FROM import_state WHERE key = ?`).bind(STALE_KEY_PREFIX + k),
    ),
  ];
  if (cleanupStmts.length) await env.DB.batch(cleanupStmts);
  return keysToDelete;
}

// Reads the active generation's cached body from STAGING R2 when available, or
// builds from D1. When an active snapshot already existed for (gen, rev) and
// reading it failed transiently, returns the fresh D1 body WITHOUT overwriting
// R2 or Cache API under the existing token (so other PoPs are never stuck on
// stale content with the same token). Only fills R2 + Cache API on a genuine
// missing-snapshot miss.
export async function loadPhotosExportBody(
  env: ExportsEnv, ctx?: ExecutionContext, prefetched?: ExportToken,
): Promise<{ body: string; token: string | null }> {
  const cur = prefetched ?? await readPhotosToken(env.DB);
  const r2 = r2Of(env);
  const hasActive = Boolean(cur.r2Key?.startsWith(photosExportPrefix(cur.gen, cur.rev)));
  if (typeof r2?.get === 'function' && hasActive) {
    try {
      const obj = await r2.get(cur.r2Key!);
      if (obj) return { body: await obj.text(), token: cur.token };
    } catch {
      const { body } = await buildPhotosExport(env);
      return { body, token: null };
    }
  }
  const { body, fingerprint, gen } = await buildPhotosExport(env);
  if (typeof r2?.put === 'function') {
    const store = safePutSnapshot(env, 'photos', body, gen, cur.rev, cur.rev, {
      httpMetadata: { contentType: 'application/json; charset=utf-8', cacheControl: `public, max-age=${EXPORT_TTL}` },
      customMetadata: { fingerprint, gen },
    }).catch(() => false);
    if (ctx?.waitUntil) ctx.waitUntil(store);
    else await store;
  }
  return { body, token: `${gen}-${cur.rev}` };
}

export async function loadSitemapXml(
  env: ExportsEnv, ctx?: ExecutionContext, prefetched?: ExportToken,
): Promise<{ xml: string; token: string | null }> {
  const cur = prefetched ?? await readSitemapToken(env.DB);
  const r2 = r2Of(env);
  const hasActive = Boolean(cur.r2Key?.startsWith(sitemapPrefix(cur.gen, cur.rev)));
  if (typeof r2?.get === 'function' && hasActive) {
    try {
      const obj = await r2.get(cur.r2Key!);
      if (obj) return { xml: await obj.text(), token: cur.token };
    } catch {
      const { xml } = await buildSitemap(env);
      return { xml, token: null };
    }
  }
  const { xml, gen } = await buildSitemap(env);
  if (typeof r2?.put === 'function') {
    const store = safePutSnapshot(env, 'sitemap', xml, gen, cur.rev, cur.rev, {
      httpMetadata: { contentType: 'application/xml; charset=utf-8', cacheControl: `public, max-age=${EXPORT_TTL}` },
      customMetadata: { gen },
    }).catch(() => false);
    if (ctx?.waitUntil) ctx.waitUntil(store);
    else await store;
  }
  return { xml, token: `${gen}-${cur.rev}` };
}
