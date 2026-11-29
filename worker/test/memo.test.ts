// src/memo.ts: a heavy D1 read runs once per key and data centre while the
// cache holds it, and a missing or broken Cache API never fails the request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memo } from '../src/memo.ts';

// The Cache API is not in Node: a Map stands in for caches.default.
function fakeCaches(broken = false) {
  const store = new Map<string, Response>();
  const def = {
    async match(req: Request) {
      if (broken) throw new Error('cache down');
      return store.get(req.url)?.clone();
    },
    async put(req: Request, res: Response) {
      if (broken) throw new Error('cache down');
      store.set(req.url, res);
    },
  };
  (globalThis as { caches?: unknown }).caches = { default: def };
  return store;
}
const restore = () => { delete (globalThis as { caches?: unknown }).caches; };

test('computes once per key and serves the rest from the cache', async (t) => {
  t.after(restore);
  const store = fakeCaches();
  let runs = 0;
  const compute = async () => ({ total: ++runs });
  assert.deepEqual(await memo('https://x.test', 'facets', 600, compute), { total: 1 });
  assert.deepEqual(await memo('https://x.test', 'facets', 600, compute), { total: 1 });
  assert.equal(runs, 1);
  // Another key (another user's bell, a cleared mark) computes again.
  await memo('https://x.test', 'alerts/u1/2026-01-01T00:00:00Z', 300, compute);
  assert.equal(runs, 2);
  const [url] = store.keys();
  assert.match(url, /^https:\/\/x\.test\/__memo\//);
  assert.equal(store.get(url)!.headers.get('cache-control'), 'max-age=600');
});

test('without the Cache API, or with it failing, it just computes', async (t) => {
  t.after(restore);
  restore();
  let runs = 0;
  const compute = async () => ++runs;
  await memo('https://x.test', 'k', 60, compute);
  await memo('https://x.test', 'k', 60, compute);
  assert.equal(runs, 2);
  fakeCaches(true);
  assert.equal(await memo('https://x.test', 'k', 60, compute), 3);
});
