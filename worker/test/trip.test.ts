// The trip page (src/trip.ts) and what public/trip.js takes from brand/.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';

import worker from '../src/index.ts';
import { SITES_KEY } from '../src/sites.ts';
import { QUESTIONS, forget, hasQuestion, planPhotoTrip } from '../src/trip.ts';

beforeEach(() => forget());

const PUBLIC = join(import.meta.dirname, '..', 'public');
const ctx = { waitUntil() {} } as never;
// No DB binding: the page must not need one.
const get = (path: string) => worker.fetch(new Request(`https://olhaoposto.ocarroeletrico.com${path}`), {} as never, ctx);

test('the trip page, in both languages, without the database', async () => {
  for (const [path, title, other] of [['/volta', 'Caça aos Postos', '/en/trip'], ['/en/trip', 'Caça aos Postos', '/volta']]) {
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
    assert.ok(head[1].startsWith(title), head[1]);
    assert.ok(body.includes(`<meta property="og:title" content="${title} · `), path);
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

const START = { lat: 41.157, lon: -8.579, mode: 'foot' as const, minutes: 60 };
const SITES = {
  sites: [['EDP-PRT-00001', 41.16, -8.58, 1, 0, 'Um'], ['EDP-PRT-00002', 41.161, -8.58, 1, 1, 'Dois']],
};
const ROWS = [{ oop: 'EDP-PRT-00002', lat: 41.161, lon: -8.58, raw: ['Aceita cartão?'], tasks: ['card'], el: 'node/1' }];
const sitesEnv = (body: unknown) => ({
  PICTURES: {
    get: async (k: string) => k === SITES_KEY
      ? { text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) }
      : null,
  },
});
const ids = (trip: any) => trip.stops.map((s: any) => s.id).sort();

test('plan_photo_trip: the map file and the questions, and no D1', async () => {
  const env = sitesEnv(SITES);
  const asked: string[] = [];
  const from = (res: () => Response) => async (url: string) => { asked.push(url); return res(); };
  const trip = await planPhotoTrip(env as never, START, from(() => Response.json({ rows: ROWS }))) as any;
  assert.deepEqual(asked, [`${QUESTIONS}/data/confirmar.json`]);
  assert.deepEqual(trip.stops.map((s: any) => [s.id, s.needs]).sort(), [['EDP-PRT-00001', ['photo']], ['EDP-PRT-00002', ['answer']]]);
  assert.ok(trip.trip_page.startsWith('https://olhaoposto.ocarroeletrico.com/volta#v1=foot;'));
  const again = await planPhotoTrip(env as never, { ...START, skip: ['EDP-PRT-00001'] }, from(() => Response.json({ rows: ROWS }))) as any;
  assert.deepEqual(again.stops.map((s: any) => s.id), ['EDP-PRT-00002']);
  assert.equal(asked.length, 1); // both files came from memory
  for (const res of [() => new Response('', { status: 500 }), () => Response.json({ rows: {} }), () => Response.json(null)]) {
    forget();
    const without = await planPhotoTrip(env as never, START, from(res)) as any;
    assert.equal(without.questions_unavailable, true);
    assert.deepEqual(without.stops.map((s: any) => s.id), ['EDP-PRT-00001']);
  }
  forget();
  const many = { sites: Array.from({ length: 30 }, (_, i) => [`EDP-PRT-${10000 + i}`, 41.158 + i / 10000, -8.579, 1, 0, 'Um']) };
  const full = sitesEnv(many);
  const long = { ...START, mode: 'car' as const, minutes: 480 };
  const capped = await planPhotoTrip(full as never, long, from(() => Response.json({ rows: ROWS }))) as any;
  assert.deepEqual([capped.stops.length, capped.stop_limit_reached], [24, true]);
  const three = await planPhotoTrip(full as never, { ...long, max_stops: 3 }, from(() => Response.json({ rows: ROWS }))) as any;
  assert.deepEqual([three.stops.length, three.stop_limit_reached], [3, undefined]);
  forget();
  assert.equal(await planPhotoTrip({ PICTURES: { get: async () => null } } as never, START, from(() => Response.json({ rows: ROWS }))), null);
});

test('plan_photo_trip: a missing or broken map file gives null, not an error', async () => {
  const confirm = async () => Response.json({ rows: ROWS });
  const cases: Array<() => Promise<{ text(): Promise<string> } | null>> = [
    async () => null,
    async () => ({ text: async () => '{not json' }),
    async () => ({ text: async () => { throw new Error('R2 down'); } }),
    async () => ({ text: async () => JSON.stringify({ sites: [] }) }),
    async () => ({ text: async () => JSON.stringify({ sites: [null, ['x', 'y']] }) }),
    async () => ({ text: async () => JSON.stringify(null) }),
  ];
  for (const get of cases) {
    forget();
    const env = { PICTURES: { get: async (k: string) => (k === SITES_KEY ? get() : null) } };
    assert.equal(await planPhotoTrip(env as never, START, confirm), null);
  }
});

test('plan_photo_trip: a broken map file keeps the last good list, and retries after a minute', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let body: unknown = SITES;
  let gets = 0;
  const env = { PICTURES: { get: async (k: string) => {
    if (k !== SITES_KEY) return null;
    gets++;
    const b = body;
    return { text: async () => (typeof b === 'string' ? b : JSON.stringify(b)) };
  } } };
  let asked = 0;
  const fetcher = async () => { asked++; return Response.json({ rows: ROWS }); };
  const first = await planPhotoTrip(env as never, START, fetcher) as any;
  assert.deepEqual(ids(first), ['EDP-PRT-00001', 'EDP-PRT-00002']);
  assert.equal(gets, 1);
  t.mock.timers.tick(59 * 60_000);
  await planPhotoTrip(env as never, START, fetcher);
  assert.equal(gets, 1); // within the 60 min TTL
  assert.equal(asked, 1);
  t.mock.timers.tick(2 * 60_000); // 61 min: both files are stale
  for (const bad of ['{broken', JSON.stringify({ sites: [null] }), JSON.stringify({ sites: [] })]) {
    const before: number = gets;
    body = bad;
    const kept = await planPhotoTrip(env as never, START, fetcher) as any;
    assert.equal(gets, before + 1);
    assert.deepEqual(ids(kept), ['EDP-PRT-00001', 'EDP-PRT-00002']);
    assert.ok(!kept.questions_unavailable);
    // Retried after a minute, not on every call.
    t.mock.timers.tick(61_000);
  }
  assert.equal(gets, 4);
  body = { sites: [['EDP-PRT-00003', 41.161, -8.58, 1, 0, 'Três']] };
  const fresh = await planPhotoTrip(env as never, START, fetcher) as any;
  assert.deepEqual(ids(fresh), ['EDP-PRT-00003']);
  assert.equal(gets, 5);
});

test('plan_photo_trip: broken questions fall back to the last good ones, and retry', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const env = sitesEnv(SITES);
  let asked = 0;
  let reply: () => Response = () => Response.json({ rows: ROWS });
  const fetcher = async () => { asked++; return reply(); };
  const first = await planPhotoTrip(env as never, START, fetcher) as any;
  assert.equal(asked, 1);
  assert.ok(ids(first).includes('EDP-PRT-00002'));
  t.mock.timers.tick(61 * 60_000);
  reply = () => Response.json({ rows: [null] });
  const fallback = await planPhotoTrip(env as never, START, fetcher) as any;
  assert.equal(asked, 2);
  assert.ok(ids(fallback).includes('EDP-PRT-00002'));
  assert.ok(!fallback.questions_unavailable);
  // While the retry is not due, the last good questions stand in without a fetch.
  await planPhotoTrip(env as never, START, fetcher);
  assert.equal(asked, 2);
  t.mock.timers.tick(61_000);
  const still = await planPhotoTrip(env as never, START, fetcher) as any;
  assert.equal(asked, 3);
  assert.ok(ids(still).includes('EDP-PRT-00002'));
  assert.ok(!still.questions_unavailable);
  // A later good empty file replaces them: every question has its answer.
  t.mock.timers.tick(61_000);
  reply = () => Response.json({ rows: [] });
  const answered = await planPhotoTrip(env as never, START, fetcher) as any;
  assert.equal(asked, 4);
  assert.ok(!ids(answered).includes('EDP-PRT-00002'));
  assert.ok(!answered.questions_unavailable);
});

test('plan_photo_trip: concurrent calls share one load of each file', async () => {
  let gets = 0;
  let fetches = 0;
  const gate = Promise.withResolvers<void>();
  const env = { PICTURES: { get: async (k: string) => {
    if (k !== SITES_KEY) return null;
    gets++;
    await gate.promise;
    return { text: async () => JSON.stringify(SITES) };
  } } };
  const fetcher = async () => { fetches++; await gate.promise; return Response.json({ rows: ROWS }); };
  const both = Promise.all([planPhotoTrip(env as never, START, fetcher), planPhotoTrip(env as never, START, fetcher)]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  gate.resolve();
  const [a, b] = await both as any[];
  assert.equal(gets, 1);
  assert.equal(fetches, 1);
  assert.deepEqual(ids(a), ['EDP-PRT-00001', 'EDP-PRT-00002']);
  assert.deepEqual(ids(b), ['EDP-PRT-00001', 'EDP-PRT-00002']);
});

test('hasQuestion: its two-second deadline still holds when it joins a slower refresh', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = Promise.withResolvers<Response>();
  const fetcher = async () => gate.promise;
  const trip = planPhotoTrip(sitesEnv(SITES) as never, START, fetcher) as Promise<any>;
  const asked = hasQuestion(['EDP-PRT-00002'], fetcher);
  t.mock.timers.tick(2000);
  assert.equal(await asked, false);
  gate.resolve(Response.json({ rows: ROWS }));
  const done = await trip;
  assert.ok(ids(done).includes('EDP-PRT-00002'));
  assert.equal(await hasQuestion(['EDP-PRT-00002'], fetcher), true);
});

test('hasQuestion: uses the cached questions, and false when they fail', async () => {
  let calls = 0;
  const good = async () => { calls++; return Response.json({ rows: ROWS }); };
  assert.equal(await hasQuestion(['EDP-PRT-00002'], good), true);
  assert.equal(await hasQuestion(['EDP-PRT-00002'], good), true);
  assert.equal(await hasQuestion(['nope'], good), false);
  assert.equal(calls, 1);
  forget();
  const down = async () => { calls++; return new Response('', { status: 500 }); };
  assert.equal(await hasQuestion(['EDP-PRT-00002'], down), false);
  assert.equal(await hasQuestion(['EDP-PRT-00002'], down), false);
  assert.equal(calls, 2); // the failure is cached for the retry interval too
});
