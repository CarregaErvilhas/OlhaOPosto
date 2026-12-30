// Legacy trip redirects (/volta, /en/trip -> Cabo Solto) and MCP plan_photo_trip.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';

import worker from '../src/index.ts';
import { readMissions } from '../../cabosolto/volta.js';
import { MISSIONS_KEY, buildSites } from '../src/sites.ts';
import { forget, planPhotoTrip } from '../src/trip.ts';
import { d1 } from './d1.ts';

beforeEach(() => forget());

const ctx = { waitUntil() {} } as never;
// No DB binding: the redirects must not need one.
const get = (path: string) => worker.fetch(new Request(`https://olhaoposto.ocarroeletrico.com${path}`), {} as never, ctx);

test('legacy trip paths redirect 301 to the standalone Cabo Solto site', async () => {
  for (const [path, target] of [
    ['/volta', 'https://cabosolto.ocarroeletrico.com/'],
    ['/en/trip', 'https://cabosolto.ocarroeletrico.com/en/'],
  ]) {
    const res = await get(path);
    assert.equal(res.status, 301, path);
    assert.equal(res.headers.get('location'), target, path);
  }
});

const START = { lat: 41.157, lon: -8.579, mode: 'foot' as const, minutes: 60 };
const place = (id: string, lat: number, extra: object = {}) => ({ id, lat, lon: -8.58, name: 'Um', photo: true, ...extra });
const list = (...places: unknown[]) => ({ v: 1, credit: { name: 'Somebody', url: 'https://example.org/map' }, hints: [], places });
const MISSIONS = list(place('EDP-PRT-00001', 41.16), place('EDP-PRT-00002', 41.161, { photo: undefined, asks: [{ id: 'EDP-PRT-00002', lat: 41.161, lon: -8.58, text: ['Aceita cartão?'] }] }));
// The bucket with the list, and how many times it was read. Nothing else is there.
function bucket(body: unknown) {
  const r2 = {
    body, gets: 0, gate: Promise.resolve(),
    async get(k: string) {
      if (k !== MISSIONS_KEY) return null;
      r2.gets++;
      await r2.gate;
      return r2.body === null ? null : { text: async () => (typeof r2.body === 'string' ? r2.body : JSON.stringify(r2.body)) };
    },
  };
  return r2;
}
const trip = (r2: object, extra: object = {}) => planPhotoTrip({ PICTURES: r2 } as never, { ...START, ...extra }) as Promise<any>;
const ids = (t: any) => t.stops.map((s: any) => s.id).sort();

test('plan_photo_trip: the list from R2, kept in memory, and no D1', async () => {
  const r2 = bucket(MISSIONS);
  const got = await trip(r2);
  assert.deepEqual(got.stops.map((s: any) => [s.id, s.needs]).sort(), [['EDP-PRT-00001', ['photo']], ['EDP-PRT-00002', ['answer']]]);
  assert.ok(got.trip_page.startsWith('https://cabosolto.ocarroeletrico.com/#v1=foot;'));
  assert.deepEqual(ids(await trip(r2, { skip: ['EDP-PRT-00001'] })), ['EDP-PRT-00002']);
  assert.equal(r2.gets, 1);
  forget();
  const many = bucket(list(...Array.from({ length: 30 }, (_, i) => place(`EDP-PRT-${10000 + i}`, 41.158 + i / 10000))));
  const capped = await trip(many, { mode: 'car', minutes: 480 });
  assert.deepEqual([capped.stops.length, capped.stop_limit_reached], [24, true]);
  const three = await trip(many, { mode: 'car', minutes: 480, max_stops: 3 });
  assert.deepEqual([three.stops.length, three.stop_limit_reached], [3, undefined]);
});

// The engine's own fixture has what a filter would leave out or rename.
test('plan_photo_trip: every place of the list, with its name and questions as they come', async () => {
  const file = JSON.parse(String(readFileSync(join(import.meta.dirname, '../../cabosolto/test/fixtures/missions.json'))));
  const { lat, lon } = file.places[0];
  for (const lang of ['pt', 'en'] as const) {
    const { stops } = await trip(bucket(file), { lat, lon, mode: 'car', minutes: 480, lang });
    const said = new Map(stops.map((s: any) => [s.id, [s.name, (s.questions ?? []).map((q: any) => q.text)]]));
    assert.deepEqual(said.size, file.places.length);
    for (const p of file.places) assert.deepEqual(said.get(p.id), [p.name[lang] ?? p.name, (p.asks ?? []).map((a: any) => a.text)]);
  }
});

test('the list this Worker writes is the one the engine reads, whole', async () => {
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, name, municipality, lat, lon, updated_at) VALUES ('A1', 'Um', 'Porto', 41.16, -8.58, 'x'), ('A2', NULL, 'Porto', 41.161, -8.58, 'x');
    INSERT INTO stations (id, source, lifecycle, lat, lon, updated_at) VALUES ('CNF-7cc6e8869e', 'lead', 'unconfirmed', 41.162, -8.58, 'x')`);
  db.sql.prepare('UPDATE stations SET questions = ? WHERE id <> ?').run(JSON.stringify([{ id: 'A2', text: ['Aceita cartão?'], hints: [{ pt: 'Diz', en: 'Say' }], lead: true }]), 'A1');
  const { missionsBody } = await buildSites({ DB: db } as never);
  const file = JSON.parse(missionsBody);
  const read: any[] = readMissions(file);
  assert.deepEqual(read.map((p) => [p.id, p.name, p.photo, p.maybe]), file.places.map((p: any) => [p.id, p.name, !!p.photo, !!p.maybe]));
  assert.deepEqual(read.flatMap((p) => p.asks), [{ id: 'A2', text: ['Aceita cartão?'], hints: [{ pt: 'Diz', en: 'Say' }], credit: file.credit }]);
});

test('plan_photo_trip: with no usable list, null; a broken one keeps the last good, and is asked for again after a minute', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const broken = [null, '{not json', {}, { sites: [] }, { ...MISSIONS, v: 2 }, list(), list(null)];
  for (const body of broken) {
    forget();
    assert.equal(await trip(bucket(body)), null);
  }
  forget();
  const r2 = bucket(MISSIONS);
  await trip(r2);
  t.mock.timers.tick(59 * 60_000);
  await trip(r2);
  assert.equal(r2.gets, 1);
  t.mock.timers.tick(2 * 60_000);
  for (const body of broken) {
    r2.body = body;
    const before: number = r2.gets;
    assert.equal(ids(await trip(r2)).length, 2);
    await trip(r2);
    assert.equal(r2.gets, before + 1);
    t.mock.timers.tick(61_000);
  }
  r2.body = list(place('EDP-PRT-00003', 41.161));
  assert.deepEqual(ids(await trip(r2)), ['EDP-PRT-00003']);
});

test('plan_photo_trip: concurrent calls share one load', async () => {
  const r2 = bucket(MISSIONS);
  const gate = Promise.withResolvers<void>();
  r2.gate = gate.promise;
  const both = Promise.all([trip(r2), trip(r2)]);
  gate.resolve();
  for (const got of await both) assert.equal(got.stops.length, 2);
  assert.equal(r2.gets, 1);
});
