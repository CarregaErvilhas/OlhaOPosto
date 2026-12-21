// A D1 result kept for a few minutes in this data centre's Cache API.
//
// D1 Free stops every query, writes included, once a day reads 5 million rows
// (Docs/cloudflare.md, section 4). A query that scans a whole table costs
// thousands of rows each time, and a page whose URL varies (paging, filters,
// crawlers) or that a moderator's browser asks for on every page (the bell)
// runs it again and again. memo keeps the value as JSON under a fixed internal
// path on the request's own host, so every URL shares one copy. Workers
// responses are not kept by the CDN on their own, hence the Cache API.
//
// Without the Cache API (Node tests, scripts) it just computes. A failing
// cache never fails the request: the value is computed instead.

const PREFIX = '/__memo/';

// The internal URL a key is kept under, for a purge that must not wait for
// the TTL (a takedown and /api/v1/main-photos).
export const memoUrl = (origin: string | URL, key: string) => new URL(PREFIX + encodeURIComponent(key), origin).href;

// The public list of main photos (src/index.ts), purged by a takedown.
export const MAIN_PHOTOS_MEMO = 'main-photos';
// The home page's recent photo stations (src/index.ts), purged alongside photo changes.
export const HOME_RECENT_MEMO = 'home-recent';
// The home page's photo & site-coverage stats from R2 sites.json customMetadata
// (src/index.ts). Intentionally not purged on photo approval: backed by the
// hourly R2 snapshot, so values may trail approvals by up to ~1 h + 5 min.
export const HOME_STATS_MEMO = 'home-stats';

export async function memo<T>(origin: string | URL, key: string, ttlSeconds: number, compute: () => Promise<T>): Promise<T> {
  if (typeof caches === 'undefined') return compute();
  const req = new Request(memoUrl(origin, key));
  const hit = await caches.default.match(req).catch(() => undefined);
  if (hit) return (await hit.json()) as T;
  const value = await compute();
  const res = new Response(JSON.stringify(value), {
    headers: { 'content-type': 'application/json', 'cache-control': `max-age=${ttlSeconds}` },
  });
  await caches.default.put(req, res).catch(() => {});
  return value;
}

export async function memoGet<T>(origin: string | URL, key: string): Promise<T | undefined> {
  if (typeof caches === 'undefined') return undefined;
  const hit = await caches.default.match(new Request(memoUrl(origin, key))).catch(() => undefined);
  return hit ? ((await hit.json()) as T) : undefined;
}

// Write a value computed elsewhere (a page that just read everything), or drop
// one a decision made stale. Best effort, like memo: it expires on its own.
export async function memoPut(origin: string | URL, key: string, ttlSeconds: number, value: unknown): Promise<void> {
  if (typeof caches === 'undefined') return;
  await caches.default.put(new Request(memoUrl(origin, key)), new Response(JSON.stringify(value), {
    headers: { 'content-type': 'application/json', 'cache-control': `max-age=${ttlSeconds}` },
  })).catch(() => {});
}

export async function memoDrop(origin: string | URL, key: string): Promise<void> {
  if (typeof caches === 'undefined') return;
  await caches.default.delete(new Request(memoUrl(origin, key))).catch(() => false);
}
