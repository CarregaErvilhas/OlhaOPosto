// R2-backed precomputed exports for /api/v1/photos.json and /sitemap.xml.
//
// Both endpoints scan whole tables (photos, stations, locations, evses), so
// rebuilding them per Cloudflare PoP via Cache API alone multiplies D1 reads
// across crawlers and approvals. Instead, the hourly cron stores generation-
// keyed snapshots in R2 under `_internal/` and requests serve them from
// Cache API -> R2 (1 PK lookup in import_state, 0 table scans), falling back
// to D1 only when the active generation's R2 object is absent.
//
// Every snapshot key includes `(export_gen, rev)` so:
// - an in-flight R2 put or Cache API put from an older generation can NEVER
//   become readable on the active key after a concurrent takedown bumps
//   export_gen;
// - hourly cron rebuilds advance `photos_rev` / `sitemap_rev` atomically via
//   compare-and-set on `(export_gen, rev)`, switching every PoP immediately;
// - failed R2 deletions of superseded snapshots are tracked in `export_stale_keys`
//   and retried by takedown reconciliation and the hourly cron.
import { listActiveLocations, listStations, type Env } from './data.ts';
import { PICTURES } from './pages.ts';
import { exportPhotos } from './photoapi.ts';
import { listSitemapPhotos } from './photopage.ts';
import { PHOTOS_EXPORT, SITEMAP } from './placecache.ts';
import { purgeUrls, queuePurge, type PublishEnv } from './publish.ts';
import { FORCED_HOUR, type SitesEnv } from './sites.ts';
import { sitemapXml } from './sitemap.ts';

const EXPORT_TTL = 86400;
const EXPORT_VERSION = 1;

export const photosExportKey = (gen: string, rev: string) => `_internal/export/photos.${gen}-${rev}.json`;
export const sitemapKey = (gen: string, rev: string) => `_internal/sitemap.${gen}-${rev}.xml`;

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

export interface ExportToken {
  gen: string;
  rev: string;
  token: string;
}

interface ExportState {
  gen: string;
  photosRev: string;
  sitemapRev: string;
  photosR2Key: string | null;
  sitemapR2Key: string | null;
  sitemapDirty: boolean;
  staleKeys: string[];
}

function parseStaleKeys(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
  } catch {
    return [];
  }
}

async function readExportState(db: D1Database): Promise<ExportState> {
  const { results } = await db.prepare(
    `SELECT key, value FROM import_state
      WHERE key IN ('export_gen', 'photos_rev', 'sitemap_rev', 'photos_r2_key', 'sitemap_r2_key', 'sitemap_dirty', 'export_stale_keys')`,
  ).all<{ key: string; value: string }>();
  const map = new Map(results.map((r) => [r.key, r.value]));
  return {
    gen: map.get('export_gen') ?? '0',
    photosRev: map.get('photos_rev') ?? '0',
    sitemapRev: map.get('sitemap_rev') ?? '0',
    photosR2Key: map.get('photos_r2_key') || null,
    sitemapR2Key: map.get('sitemap_r2_key') || null,
    sitemapDirty: map.get('sitemap_dirty') === '1',
    staleKeys: parseStaleKeys(map.get('export_stale_keys')),
  };
}

async function recordStaleKey(db: D1Database, key: string): Promise<void> {
  const row = await db.prepare(`SELECT value FROM import_state WHERE key = 'export_stale_keys'`).first<{ value: string }>();
  const current = parseStaleKeys(row?.value);
  if (current.includes(key)) return;
  const next = JSON.stringify([...current, key]);
  await db.prepare(
    `INSERT INTO import_state (key, value) VALUES ('export_stale_keys', ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).bind(next).run();
}

async function removeStaleKeys(db: D1Database, removed: string[]): Promise<void> {
  if (!removed.length) return;
  const row = await db.prepare(`SELECT value FROM import_state WHERE key = 'export_stale_keys'`).first<{ value: string }>();
  const remaining = parseStaleKeys(row?.value).filter((k) => !removed.includes(k));
  if (remaining.length) {
    await db.prepare(
      `INSERT INTO import_state (key, value) VALUES ('export_stale_keys', ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).bind(JSON.stringify(remaining)).run();
  } else {
    await db.prepare(`DELETE FROM import_state WHERE key = 'export_stale_keys'`).run();
  }
}

export async function readExportGen(db: D1Database): Promise<string> {
  const row = await db.prepare(`SELECT value FROM import_state WHERE key = 'export_gen'`).first<{ value: string }>();
  return row?.value ?? '0';
}

export async function readPhotosToken(db: D1Database): Promise<ExportToken> {
  const s = await readExportState(db);
  return { gen: s.gen, rev: s.photosRev, token: `${s.gen}-${s.photosRev}` };
}

export async function readSitemapToken(db: D1Database): Promise<ExportToken> {
  const s = await readExportState(db);
  return { gen: s.gen, rev: s.sitemapRev, token: `${s.gen}-${s.sitemapRev}` };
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

// Writes a generation-scoped snapshot to R2 and atomically records its pointer
// (and advances rev for cron builds) only when (export_gen, rev) still match
// what the build started from. If a concurrent takedown or newer build won the
// race, the just-written object is never exposed on the active key and is
// deleted immediately (or queued in export_stale_keys if R2 delete fails).
async function safePutSnapshot(
  env: SitesEnv,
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

  const key = kind === 'photos' ? photosExportKey(genBefore, nextRev) : sitemapKey(genBefore, nextRev);
  const prevKey = kind === 'photos' ? before.photosR2Key : before.sitemapR2Key;
  const revKey = kind === 'photos' ? 'photos_rev' : 'sitemap_rev';
  const r2KeyName = kind === 'photos' ? 'photos_r2_key' : 'sitemap_r2_key';

  await r2.put(key, body, options);

  const guard =
    `COALESCE((SELECT value FROM import_state WHERE key = 'export_gen'), '0') = ?3
     AND COALESCE((SELECT value FROM import_state WHERE key = ?4), '0') = ?5`;
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO import_state (key, value)
        SELECT ?1, ?2 WHERE ${guard}
            ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).bind(r2KeyName, key, genBefore, revKey, curRev),
  ];
  if (kind === 'sitemap') {
    stmts.push(env.DB.prepare(
      `UPDATE import_state SET value = '0'
        WHERE key = 'sitemap_dirty'
          AND COALESCE((SELECT value FROM import_state WHERE key = 'export_gen'), '0') = ?1
          AND COALESCE((SELECT value FROM import_state WHERE key = ?2), '0') = ?3`,
    ).bind(genBefore, revKey, curRev));
  }
  if (nextRev !== curRev) {
    stmts.push(env.DB.prepare(
      `INSERT INTO import_state (key, value)
        SELECT ?1, ?2 WHERE ${guard}
            ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).bind(revKey, nextRev, genBefore, revKey, curRev));
  }
  const results = await env.DB.batch(stmts);
  const committed = (results[0]?.meta?.changes ?? 0) > 0;
  if (!committed) {
    if (typeof r2.delete === 'function') {
      try { await r2.delete(key); } catch { await recordStaleKey(env.DB, key).catch(() => {}); }
    }
    return false;
  }
  if (prevKey && prevKey !== key && typeof r2.delete === 'function') {
    try { await r2.delete(prevKey); } catch { await recordStaleKey(env.DB, prevKey).catch(() => {}); }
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

// Writes a new revision of photos.json to R2 with its fingerprint metadata.
export async function writePhotosExport(env: SitesEnv): Promise<boolean> {
  const curRev = (await readExportState(env.DB)).photosRev;
  const nextRev = String(Number(curRev) + 1);
  const { body, fingerprint, gen } = await buildPhotosExport(env);
  return safePutSnapshot(env, 'photos', body, gen, curRev, nextRev, {
    httpMetadata: { contentType: 'application/json; charset=utf-8', cacheControl: `public, max-age=${EXPORT_TTL}` },
    customMetadata: { fingerprint, gen },
  });
}

// Writes a new revision of sitemap.xml to R2 and clears sitemap_dirty when stored cleanly.
export async function writeSitemap(env: SitesEnv): Promise<boolean> {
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
// - retries deleting any obsolete snapshot keys recorded in export_stale_keys.
// Each export runs under its own error boundary so a failure in one does not
// block refreshing or purging the other.
export async function refreshExports(
  env: SitesEnv & PublishEnv, at: Date, fetcher: Fetch = fetch,
): Promise<{ photos: boolean; sitemap: boolean }> {
  const r2 = r2Of(env);
  if (typeof r2?.head !== 'function' || typeof r2?.put !== 'function') return { photos: false, sitemap: false };
  const forced = at.getUTCHours() === FORCED_HOUR;
  const state = await readExportState(env.DB);

  let photosRebuilt = false;
  try {
    const photosMeta = await r2.head(photosExportKey(state.gen, state.photosRev));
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
    const sitemapMeta = await r2.head(sitemapKey(state.gen, state.sitemapRev));
    if (forced || !sitemapMeta || state.sitemapDirty) {
      sitemapRebuilt = await writeSitemap(env);
    }
  } catch (err) {
    console.error('refreshExports sitemap failed:', err);
  }

  let cleanedStale: string[] = [];
  if (typeof r2.delete === 'function') {
    try {
      const latestStale = (await readExportState(env.DB)).staleKeys;
      if (latestStale.length) {
        await r2.delete(latestStale);
        await removeStaleKeys(env.DB, latestStale);
        cleanedStale = latestStale;
      }
    } catch (err) {
      console.error('refreshExports stale cleanup failed:', err);
    }
  }

  const toPurge = [
    ...(photosRebuilt ? [PHOTOS_EXPORT] : []),
    ...(sitemapRebuilt ? [SITEMAP] : []),
    ...cleanedStale.map((k) => `${PICTURES}/${k}`),
  ];
  if (toPurge.length) {
    const purged = await purgeUrls(env, toPurge, fetcher).catch(() => false);
    if (!purged && env.CF_ZONE_ID && env.CF_CACHE_PURGE_TOKEN) {
      await queuePurge(env, toPurge, at).catch(() => {});
    }
  }
  return { photos: photosRebuilt, sitemap: sitemapRebuilt };
}

// Called on takedown (src/takedown.ts): deletes the previously recorded R2
// snapshot objects and any queued obsolete keys, returning the deleted keys so
// the caller can purge their public pictures.* URLs too. Propagates R2 errors
// so hideCopies records the failure and retries cleanup.
export async function invalidateExports(env: SitesEnv, includeSitemap: boolean): Promise<string[]> {
  const r2 = r2Of(env);
  if (typeof r2?.delete !== 'function') return [];
  const state = await readExportState(env.DB);
  const targets: { stateKey: string; r2Key: string }[] = [];
  if (state.photosR2Key) targets.push({ stateKey: 'photos_r2_key', r2Key: state.photosR2Key });
  if (includeSitemap && state.sitemapR2Key) targets.push({ stateKey: 'sitemap_r2_key', r2Key: state.sitemapR2Key });
  const keysToDelete = [...new Set([...targets.map((t) => t.r2Key), ...state.staleKeys])];
  if (!keysToDelete.length) return [];
  await r2.delete(keysToDelete);
  if (targets.length) {
    await env.DB.batch(targets.map((t) =>
      env.DB.prepare(`DELETE FROM import_state WHERE key = ?1 AND value = ?2`).bind(t.stateKey, t.r2Key),
    ));
  }
  await removeStaleKeys(env.DB, state.staleKeys);
  return keysToDelete;
}

// Reads the active generation's cached body from R2 when available, or builds
// from D1 and stores it back in R2 (guarded by export_gen + rev) so subsequent
// PoPs read R2 instead of D1.
export async function loadPhotosExportBody(
  env: SitesEnv, ctx?: ExecutionContext, prefetched?: ExportToken,
): Promise<{ body: string; token: string }> {
  const cur = prefetched ?? await readPhotosToken(env.DB);
  const r2 = r2Of(env);
  if (typeof r2?.get === 'function') {
    try {
      const obj = await r2.get(photosExportKey(cur.gen, cur.rev));
      if (obj) return { body: await obj.text(), token: cur.token };
    } catch {
      // Fall back to D1 if R2 get or body read fails.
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
  env: SitesEnv, ctx?: ExecutionContext, prefetched?: ExportToken,
): Promise<{ xml: string; token: string }> {
  const cur = prefetched ?? await readSitemapToken(env.DB);
  const r2 = r2Of(env);
  if (typeof r2?.get === 'function') {
    try {
      const obj = await r2.get(sitemapKey(cur.gen, cur.rev));
      if (obj) return { xml: await obj.text(), token: cur.token };
    } catch {
      // Fall back to D1 if R2 get or body read fails.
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
