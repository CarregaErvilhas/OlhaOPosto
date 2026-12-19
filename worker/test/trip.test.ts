// The trip page (src/trip.ts) and what public/trip.js takes from brand/.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import worker from '../src/index.ts';
import { SITES_KEY } from '../src/sites.ts';
import { QUESTIONS, planPhotoTrip } from '../src/trip.ts';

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

test('plan_photo_trip: the map file and the questions, and no D1', async () => {
  const sites = { sites: [['EDP-PRT-00001', 41.16, -8.58, 1, 0, 'Um'], ['EDP-PRT-00002', 41.161, -8.58, 1, 1, 'Dois']] };
  const env = { PICTURES: { get: async (k: string) => (k === SITES_KEY ? { text: async () => JSON.stringify(sites) } : null) } };
  const rows = [{ oop: 'EDP-PRT-00002', lat: 41.161, lon: -8.58, raw: ['Aceita cartão?'], tasks: ['card'], el: 'node/1' }];
  const asked: string[] = [];
  const from = (res: () => Response) => async (url: string) => { asked.push(url); return res(); };
  const a = { lat: 41.157, lon: -8.579, mode: 'foot' as const, minutes: 60 };
  const trip = await planPhotoTrip(env as never, a, from(() => Response.json({ rows }))) as any;
  assert.deepEqual(asked, [`${QUESTIONS}/data/confirmar.json`]);
  assert.deepEqual(trip.stops.map((s: any) => [s.id, s.needs]).sort(), [['EDP-PRT-00001', ['photo']], ['EDP-PRT-00002', ['answer']]]);
  assert.ok(trip.trip_page.startsWith('https://olhaoposto.ocarroeletrico.com/volta#v1=foot;'));
  const again = await planPhotoTrip(env as never, { ...a, skip: ['EDP-PRT-00001'] }, from(() => Response.json({ rows }))) as any;
  assert.deepEqual(again.stops.map((s: any) => s.id), ['EDP-PRT-00002']);
  for (const res of [() => new Response('', { status: 500 }), () => Response.json({ rows: {} }), () => Response.json(null)]) {
    const without = await planPhotoTrip(env as never, a, from(res)) as any;
    assert.equal(without.questions_unavailable, true);
    assert.deepEqual(without.stops.map((s: any) => s.id), ['EDP-PRT-00001']);
  }
  const many = { sites: Array.from({ length: 30 }, (_, i) => [`EDP-PRT-${10000 + i}`, 41.158 + i / 10000, -8.579, 1, 0, 'Um']) };
  const full = { PICTURES: { get: async () => ({ text: async () => JSON.stringify(many) }) } };
  const long = { ...a, mode: 'car' as const, minutes: 480 };
  const capped = await planPhotoTrip(full as never, long, from(() => Response.json({ rows }))) as any;
  assert.deepEqual([capped.stops.length, capped.stop_limit_reached], [24, true]);
  const three = await planPhotoTrip(full as never, { ...long, max_stops: 3 }, from(() => Response.json({ rows }))) as any;
  assert.deepEqual([three.stops.length, three.stop_limit_reached], [3, undefined]);
  assert.equal(await planPhotoTrip({ PICTURES: { get: async () => null } } as never, a, from(() => Response.json({}))), null);
});
