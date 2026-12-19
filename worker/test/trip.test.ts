// The trip page (src/trip.ts) and what public/trip.js takes from brand/.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import worker from '../src/index.ts';
import { QUESTIONS } from '../src/trip.ts';

const PUBLIC = join(import.meta.dirname, '..', 'public');
const ctx = { waitUntil() {} } as never;
// No DB binding: the page must not need one.
const get = (path: string) => worker.fetch(new Request(`https://olhaoposto.ocarroeletrico.com${path}`), {} as never, ctx);

test('the trip page, in both languages, without the database', async () => {
  for (const [path, title, other] of [['/volta', 'Planear uma volta', '/en/trip'], ['/en/trip', 'Plan a trip', '/volta']]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    const body = await res.text();
    assert.ok(body.includes(`<h1>${title}</h1>`), path);
    assert.ok(body.includes('<div id="volta"></div>'));
    assert.ok(body.includes('<script type="module" src="/trip.js"></script>'));
    assert.ok(body.includes('<link rel="stylesheet" href="/volta.css">'));
    assert.ok(body.includes(`href="${other}" hreflang=`));
    const head = /<title>([^<]+)<\/title>\n<meta name="description" content="([^"]+)">/.exec(body)!;
    assert.ok(head[1].length <= 60 && head[2].length <= 160 && /geocaching/.test(head[2]), `${head[1].length} ${head[2].length}`);
    const data = JSON.parse(/<script type="application\/ld\+json">(.+?)<\/script>/.exec(body)![1]);
    assert.equal(data.applicationCategory, 'GameApplication');
  }
});

test('only the trip page may ask Postos PT', async () => {
  const csp = async (path: string) => (await get(path)).headers.get('content-security-policy') ?? '';
  const connect = /connect-src ([^;]+);/.exec(await csp('/volta'))?.[1].split(' ');
  assert.deepEqual(connect, ["'self'", QUESTIONS, 'https://nominatim.openstreetmap.org']);
  assert.ok(!(await csp('/ajuda')).includes(QUESTIONS));
});

test('the files the page loads are in public/, and the questions come from the allowed host', () => {
  const engine = readFileSync(join(PUBLIC, 'volta.js'), 'utf8');
  assert.ok(engine.includes(`CONFIRM_URL = '${QUESTIONS}/`));
  for (const f of ['volta-ui.js', 'volta.css', 'nominatim.js']) assert.ok(readFileSync(join(PUBLIC, f)).length > 0, f);
});
