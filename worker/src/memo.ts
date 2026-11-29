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

export async function memo<T>(origin: string | URL, key: string, ttlSeconds: number, compute: () => Promise<T>): Promise<T> {
  if (typeof caches === 'undefined') return compute();
  const req = new Request(new URL(PREFIX + encodeURIComponent(key), origin));
  const hit = await caches.default.match(req).catch(() => undefined);
  if (hit) return (await hit.json()) as T;
  const value = await compute();
  const res = new Response(JSON.stringify(value), {
    headers: { 'content-type': 'application/json', 'cache-control': `max-age=${ttlSeconds}` },
  });
  await caches.default.put(req, res).catch(() => {});
  return value;
}
