// Stations from OSM on the Worker side: a main photo and a static link like any
// other, what a merge keeps, the cron after it, the manual merge, the page and the API.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { rekey, missingStationsWithPhotos } from '../src/aliases.ts';
import { tokenHash } from '../src/auth.ts';
import { publishMissingMains, syncSiteTags } from '../src/construction.ts';
import worker from '../src/index.ts';
import { MERGE_SQL, mergeBinds } from '../src/merge.ts';
import { lostTargets } from '../src/mains.ts';
import { deletePhoto } from '../src/photoapi.ts';
import { chooseMain, publishMain, type PublishEnv } from '../src/publish.ts';
import { d1 } from './d1.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const NOW = new Date('2026-11-26T12:00:00Z');
const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';

function jpeg(width: number, height: number): Uint8Array {
  const seg = (m: number, p: number[]) => [0xff, m, (p.length + 2) >> 8, (p.length + 2) & 0xff, ...p];
  return Uint8Array.from([
    0xff, 0xd8,
    ...seg(0xe0, [74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...seg(0xdb, new Array(65).fill(1)),
    ...seg(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]),
    0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, 0x34, 0xff, 0xd9,
  ]);
}

async function world() {
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, code, name, lat, lon, source, status, osm_ref, codes, updated_at) VALUES
      ('OSM-w1', 'ALM-00114', 'ALM-00114/155', 38.67, -9.16, 'osm', 'active', 'way/1', 'ALM-00114 ALM-00155', 'x'),
      ('OSM-w2', NULL, 'Obra', 38.70, -9.20, 'osm', 'missing_from_osm', 'way/2', NULL, 'x'),
      ('MOT-ALM-00114', 'ALM-00114', 'Almada', 38.6701, -9.1601, 'nap', 'active', 'way/9', NULL, 'x');
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('mod', 1, 'Mo', 'moderator', 'x', 'x'), ('ana', 2, 'Ana', 'trusted', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('${await tokenHash('t')}', 'mod', 'x', '2999-01-01');
    INSERT INTO photos (id, station_id, panoramax_set, panoramax_id, credit, uploader_id, approved_by, status, approved_at, created_at) VALUES
      ('${A}', 'OSM-w1', 's1', 'pic-a', 'Ana', 'ana', 'ana', 'published', '2026-01-01', '2026-01-01'),
      ('${B}', 'OSM-w1', 's2', 'pic-b', 'Ana', 'ana', 'ana', 'published', '2026-02-01', '2026-02-01');
  `);
  const r2 = new Set<string>();
  const staging = new Map<string, Uint8Array>();
  for (const id of [A, B]) {
    staging.set(`${id}/main.jpg`, jpeg(1024, 768));
    staging.set(`${id}/thumb.jpg`, jpeg(400, 300));
  }
  const calls: { url: string; body?: string }[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    calls.push({ url, body: typeof init?.body === 'string' ? init.body : undefined });
    if (url.endsWith('/hd.jpg')) return new Response(jpeg(2048, 1536));
    return new Response('{}');
  };
  const env = {
    DB: db, PANORAMAX_TOKEN: 'token', PANORAMAX_URL: 'https://pano.test',
    PICTURES: { async head() { return null; }, async put(k: string) { r2.add(k); }, async delete(keys: string[]) { for (const k of keys) r2.delete(k); } },
    STAGING: { async get(k: string) { const b = staging.get(k); return b ? { arrayBuffer: async () => b.buffer } : null; }, async delete() {} },
  } as unknown as PublishEnv;
  const merge = (from: string, to: string) => {
    for (const q of MERGE_SQL) db.sql.prepare(q).run(...(mergeBinds(q, [from, to, null, 'x']) as never[]));
  };
  return { db, env, r2, calls, fetcher, merge };
}

const keys = (id: string) => [`${id}.full.jpg`, `${id}.jpg`, `${id}.thumb.jpg`];

test('a station from OSM gets a main photo and a static link, as any other', async () => {
  const w = await world();
  assert.deepEqual(await publishMain(w.env, A, 'ana', w.fetcher, NOW), ['OSM-w1']);
  assert.deepEqual([...w.r2].sort(), keys('OSM-w1'));
  // A moderator swaps it.
  assert.deepEqual((await chooseMain(w.env, 'OSM-w1', B, 'mod', w.fetcher, new Date(NOW.getTime() + 600_000))).targets, ['OSM-w1']);
  // One approved before every station could have a main gets it from the cron.
  const old = await world();
  assert.deepEqual(await publishMissingMains(old.env, old.fetcher, NOW), ['OSM-w1']);
});

test('a merge keeps the old static link and the chosen main photo; removing the photo takes both links down', async () => {
  const w = await world();
  await publishMain(w.env, A, 'ana', w.fetcher, NOW);
  await chooseMain(w.env, 'OSM-w1', B, 'mod', w.fetcher, new Date(NOW.getTime() + 600_000));
  w.merge('OSM-w1', 'MOT-ALM-00114');
  // The NAP station takes the photo the moderator had chosen, not the first approved.
  assert.deepEqual(await publishMissingMains(w.env, w.fetcher, new Date(NOW.getTime() + 1_200_000)), ['MOT-ALM-00114']);
  assert.equal(w.db.sql.prepare(`SELECT photo_id FROM selections WHERE target = 'MOT-ALM-00114'`).get()!.photo_id, B);
  assert.deepEqual([...w.r2].sort(), [...keys('MOT-ALM-00114'), ...keys('OSM-w1')]);
  // Only the NAP one is listed for apps that copy the main photos.
  const main = await (await worker.fetch(new Request(`${SITE}/api/v1/main-photos`), w.env as never, { waitUntil() {} } as never)).json() as { photos: { target: string }[] };
  assert.deepEqual(main.photos.map((p) => p.target), ['MOT-ALM-00114']);
  // Privacy first: the photo goes, and so do the copies behind both links.
  const purged: string[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    if (url.includes('/purge_cache')) purged.push(...JSON.parse(String(init!.body)).files);
    return new Response('{}');
  };
  const env = { ...w.env, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 'c' } as never;
  assert.deepEqual(await deletePhoto(env, { id: 'mod', role: 'moderator' } as never, B, { reason: 'privacy' }, fetcher as never, NOW), { ok: true });
  assert.deepEqual([...w.r2], []);
  for (const k of [...keys('MOT-ALM-00114'), ...keys('OSM-w1')]) assert.ok(purged.includes(`https://pictures.ocarroeletrico.com/${k}`), k);
  // Only the station that still has a page waits for another main photo.
  assert.deepEqual((await lostTargets(w.env as never)).map((l) => l.target), ['MOT-ALM-00114']);
});

test('after a merge with no main photo the cron publishes the first as the NAP station main, once', async () => {
  const w = await world();
  w.merge('OSM-w1', 'MOT-ALM-00114');
  assert.deepEqual(await publishMissingMains(w.env, w.fetcher, NOW), ['MOT-ALM-00114']);
  assert.deepEqual([...w.r2].sort(), ['MOT-ALM-00114.full.jpg', 'MOT-ALM-00114.jpg', 'MOT-ALM-00114.thumb.jpg']);
  const sel = w.db.sql.prepare('SELECT photo_id, published_at FROM selections WHERE target = ?').get('MOT-ALM-00114') as { photo_id: string; published_at: string };
  assert.equal(sel.photo_id, A);
  assert.ok(sel.published_at);
  // Nothing left to do on the next run; a lost main is a moderator's call.
  assert.deepEqual(await publishMissingMains(w.env, w.fetcher, NOW), []);
  w.db.sql.exec(`UPDATE selections SET published_at = NULL, lost_at = 'y'`);
  assert.deepEqual(await publishMissingMains(w.env, w.fetcher, NOW), []);
});

test('a photo that cannot be published does not hold the cron batch', async () => {
  const w = await world();
  w.db.sql.exec(`
    INSERT INTO stations (id, code, name, lat, lon, source, status, osm_ref, codes, updated_at) VALUES
      ('OSM-w3', NULL, 'Obra 3', 38.71, -9.21, 'osm', 'active', 'way/3', NULL, 'x'),
      ('MOT-ALM-00200', 'ALM-00200', 'Almada 2', 38.7101, -9.2101, 'nap', 'active', 'way/3', NULL, 'x');
    UPDATE photos SET station_id = 'OSM-w3' WHERE id = '${B}';
  `);
  w.merge('OSM-w1', 'MOT-ALM-00114');
  w.merge('OSM-w3', 'MOT-ALM-00200');
  // A's copies are gone for good: it never publishes, B's station still does.
  const env = { ...w.env, STAGING: { async get(k: string) { return k.startsWith(A) ? null : (w.env.STAGING as unknown as { get(k: string): unknown }).get(k); } } } as unknown as PublishEnv;
  for (const at of [NOW, new Date(NOW.getTime() + 6 * 3_600_000)]) {
    assert.deepEqual(await publishMissingMains(env, w.fetcher, at), ['MOT-ALM-00200']);
    w.db.sql.exec(`DELETE FROM selections`);
  }
});

test('the cron swaps the site tag on Panoramax and clears the marker', async () => {
  const w = await world();
  w.merge('OSM-w1', 'MOT-ALM-00114');
  assert.equal(await syncSiteTags(w.env, w.fetcher), 2);
  const patch = w.calls.find((c) => c.url === 'https://pano.test/api/pictures/pic-a');
  assert.deepEqual(JSON.parse(patch!.body!).semantics, [
    { action: 'delete', key: 'OlhaOPosto|site', value: 'OSM-w1' },
    { action: 'delete', key: 'OlhaOPosto|site', value: 'MOT-ALM-00114' },
    { action: 'add', key: 'OlhaOPosto|site', value: 'MOT-ALM-00114' },
  ]);
  assert.equal(w.db.sql.prepare('SELECT COUNT(*) AS n FROM photos WHERE site_tag_old IS NOT NULL').get()!.n, 0);
  assert.equal(await syncSiteTags(w.env, w.fetcher), 0);
});

test('a socket the new station does not have takes its tag off Panoramax; one it has stays', async () => {
  const w = await world();
  w.db.sql.exec(`
    INSERT INTO evses (station_id, point_id, evse_id, evse_compact, dc, updated_at) VALUES
      ('OSM-w1', 'old-1', 'PT*MOT*E*OLD*1', 'PTMOTEOLD1', 0, 'x'),
      ('OSM-w1', 'old-2', 'PT*MOT*E*ALM*2', 'PTMOTEALM2', 0, 'x'),
      ('MOT-ALM-00114', 'new-2', 'PT*MOT*E*ALM*2', 'PTMOTEALM2', 0, 'x');
    UPDATE photos SET evse_compact = 'PTMOTEOLD1' WHERE id = '${A}';
    UPDATE photos SET evse_compact = 'PTMOTEALM2' WHERE id = '${B}';
  `);
  w.merge('OSM-w1', 'MOT-ALM-00114');
  assert.equal(await syncSiteTags(w.env, w.fetcher), 2);
  const sockets = (pic: string) => (JSON.parse(w.calls.find((c) => c.url.endsWith(`/pictures/${pic}`))!.body!).semantics as { action: string; key: string; value: string }[])
    .filter((t) => t.key === 'osm|ref:EU:EVSE').map((t) => `${t.action} ${t.value}`).sort();
  assert.deepEqual(sockets('pic-a'), ['delete PT*MOT*E*ALM*2', 'delete PT*MOT*E*OLD*1']);
  assert.deepEqual(sockets('pic-b'), []);
});

test('the page of a merged station redirects; the API says lifecycle and lists the photos', async () => {
  const w = await world();
  const ctx = { waitUntil() {} } as never;
  const api = await worker.fetch(new Request(`${SITE}/api/v1/stations/OSM-w1`), w.env as never, ctx);
  const body = await api.json() as { lifecycle: string; codes: string[]; photo: unknown; photos: { id: string }[]; points: unknown[] };
  assert.equal(body.lifecycle, 'construction');
  assert.deepEqual(body.codes, ['ALM-00114', 'ALM-00155']);
  assert.equal(body.photo, null);
  assert.deepEqual(body.photos.map((p) => p.id), [A, B]);
  const html = await worker.fetch(new Request(`${SITE}/postos/OSM-w1`), w.env as never, ctx);
  assert.match(html.headers.get('content-security-policy') ?? '', /img-src 'self' https:\/\/panoramax\.ocarroeletrico\.com/);
  const search = await (await worker.fetch(new Request(`${SITE}/api/v1/stations?q=ALM-00155`), w.env as never, ctx)).json() as { results: { id: string; lifecycle?: string }[] };
  assert.deepEqual(search.results.map((r) => [r.id, r.lifecycle]), [['OSM-w1', 'construction']]);
  w.merge('OSM-w1', 'MOT-ALM-00114');
  const moved = await worker.fetch(new Request(`${SITE}/postos/OSM-w1`), w.env as never, ctx);
  assert.equal(moved.status, 301);
  assert.equal(moved.headers.get('location'), '/postos/MOT-ALM-00114');
  // Every station with no main photo is one to photograph, whatever its source.
  const missing = async () => ((await (await worker.fetch(new Request(`${SITE}/api/v1/stations?has_photo=false`), w.env as never, ctx)).json()) as { results: { id: string }[] }).results.map((r) => r.id);
  // OSM-w2 left OpenStreetMap: only while it is there.
  assert.deepEqual(await missing(), ['MOT-ALM-00114']);
  w.db.sql.exec(`UPDATE stations SET status = 'active' WHERE id = 'OSM-w2'`);
  assert.deepEqual(await missing(), ['MOT-ALM-00114', 'OSM-w2']);
});

test('sitemap.xml: stations of every source, locations and photo pages', async () => {
  const w = await world();
  const res = await worker.fetch(new Request(`${SITE}/sitemap.xml`), w.env as never, { waitUntil() {} } as never);
  assert.equal(res.status, 200);
  const xml = await res.text();
  assert.ok(xml.includes(`<loc>${SITE}/postos/MOT-ALM-00114</loc>`));
  assert.ok(xml.includes('/postos/OSM-w1<'));
  assert.ok(xml.includes(`<loc>${SITE}/p/${A}</loc>`));
});

test('the moderator page suggests the NAP station; merging by hand moves the photos', async () => {
  const w = await world();
  const rows = await missingStationsWithPhotos(w.env as never);
  assert.deepEqual(rows.map((r) => [r.id, r.suggest]), [['OSM-w1', 'MOT-ALM-00114']]);
  // Wrong NAP coordinates, kilometres away: the code still finds it.
  w.db.sql.exec(`UPDATE stations SET lat = 39.5, lon = -8.0 WHERE id = 'MOT-ALM-00114'`);
  assert.deepEqual((await missingStationsWithPhotos(w.env as never)).map((r) => [r.id, r.suggest]), [['OSM-w1', 'MOT-ALM-00114']]);
  const purges: string[][] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    if (url.includes('/purge_cache')) purges.push(JSON.parse(String(init!.body)).files);
    return new Response('{}');
  };
  const r = await rekey(new Request(`${SITE}/admin/rekey`, {
    method: 'POST', headers: { origin: SITE, cookie: '__Host-oop_session=t' },
    body: new URLSearchParams({ old: 'OSM-w1', new: 'MOT-ALM-00114', lang: 'pt' }),
  }), { ...w.env, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 'c' } as never, NOW, fetcher);
  assert.equal(r.status, 303);
  assert.match(r.headers.get('location') ?? '', /ok=merged/);
  // The photos moved: both stations' cached memos go (photos.json refreshes via R2 cron).
  const memo = (k: string) => `${SITE}/__memo/${encodeURIComponent(k)}`;
  assert.deepEqual(purges, [[memo('station/OSM-w1'), memo('station/MOT-ALM-00114'),
    ...['OSM-w1', 'MOT-ALM-00114'].flatMap((id) => [3, 20, 50].map((n) => memo(`comments/${id}/${n}`))), memo('feedback/OSM-w1'), memo('feedback/MOT-ALM-00114')]]);
  assert.deepEqual(w.db.sql.prepare('SELECT DISTINCT station_id FROM photos').all().map((x) => x.station_id), ['MOT-ALM-00114']);
  assert.equal((w.db.sql.prepare('SELECT status FROM stations WHERE id = ?').get('OSM-w1') as { status: string }).status, 'merged');
  assert.equal((w.db.sql.prepare('SELECT created_by FROM station_aliases WHERE old_id = ?').get('OSM-w1') as { created_by: string }).created_by, 'mod');
});

test('a NAP station page shows its other published photos, never its main twice', async () => {
  const w = await world();
  w.merge('OSM-w1', 'MOT-ALM-00114');
  await publishMissingMains(w.env, w.fetcher, NOW);
  const ctx = { waitUntil() {} } as never;
  const page = await (await worker.fetch(new Request(`${SITE}/postos/MOT-ALM-00114`), w.env as never, ctx)).text();
  assert.ok(page.includes('src="https://pictures.ocarroeletrico.com/MOT-ALM-00114.jpg?v='));
  assert.ok(page.includes('Outras fotos'));
  assert.ok(page.includes(`href="/p/${B}"`));
  assert.ok(page.includes('/api/pictures/pic-b/thumb.jpg'));
  assert.ok(!page.includes('/api/pictures/pic-a/thumb.jpg'));
  // Only the main left: no gallery.
  w.db.sql.exec(`UPDATE photos SET status = 'hidden' WHERE id = '${B}'`);
  const alone = await (await worker.fetch(new Request(`${SITE}/postos/MOT-ALM-00114`), w.env as never, ctx)).text();
  assert.ok(!alone.includes('Outras fotos'));
});

// Stations in service that only OSM has (lifecycle 'operating'): the same
// mechanics, other words; and a NAP station that left the NAP but is still in
// service on OSM.
test('a station in service on OSM: no chip of its own, lifecycle and access in the API', async () => {
  const w = await world();
  w.db.sql.exec(`
    INSERT INTO stations (id, code, name, municipality, lat, lon, source, status, osm_ref, osm_stalls, lifecycle, access, updated_at) VALUES
      ('OSM-w3', NULL, 'Continente Modelo Peniche', 'Peniche', 39.3679, -9.3842, 'osm', 'active', 'way/3', 'node/31 node/32', 'operating', 'customers', 'x');
    INSERT INTO stations (id, code, name, lat, lon, status, updated_at, lifecycle) VALUES
      ('HRZ-PTL-00007', 'PTL-00007', 'Ponte de Lima', 41.77, -8.59, 'missing_from_nap', 'x', 'operating');
    INSERT INTO photos (id, station_id, panoramax_set, panoramax_id, credit, uploader_id, approved_by, status, approved_at, created_at) VALUES
      ('00000000-0000-0000-0000-00000000000c', 'OSM-w3', 's3', 'pic-c', 'Ana', 'ana', 'ana', 'published', '2026-03-01', '2026-03-01');`);
  const ctx = { waitUntil() {} } as never;
  const api = await (await worker.fetch(new Request(`${SITE}/api/v1/stations/OSM-w3`), w.env as never, ctx)).json() as Record<string, unknown>;
  assert.equal(api.lifecycle, 'operating');
  assert.equal(api.access, 'customers');
  assert.deepEqual(api.codes, []);
  const page = await (await worker.fetch(new Request(`${SITE}/postos/OSM-w3`), w.env as never, ctx)).text();
  assert.ok(page.includes('<p>Fonte: OpenStreetMap</p>'));
  assert.ok(!page.includes('chip warn') && !page.includes('class="notice"'));
  assert.ok(page.includes('Só para os clientes do local'));
  assert.ok(!page.includes('Em construção'));
  const search = async () => ((await (await worker.fetch(new Request(`${SITE}/api/v1/stations?q=Peniche`), w.env as never, ctx)).json()) as { results: { id: string; lifecycle?: string }[] })
    .results.map((r) => [r.id, r.lifecycle]);
  assert.deepEqual(await search(), []);   // only for customers: in no list (test/access.test.ts)
  w.db.sql.exec(`UPDATE stations SET access = 'yes' WHERE id = 'OSM-w3'`);
  assert.deepEqual(await search(), [['OSM-w3', 'operating']]);
  // Gone from the NAP, still in service on OSM.
  const gone = await (await worker.fetch(new Request(`${SITE}/api/v1/stations/HRZ-PTL-00007`), w.env as never, ctx)).json() as Record<string, unknown>;
  assert.equal(gone.inServiceOnOsm, true);
  assert.equal(gone.lifecycle, undefined);
  const gonePage = await (await worker.fetch(new Request(`${SITE}/postos/HRZ-PTL-00007`), w.env as never, ctx)).text();
  assert.ok(gonePage.includes('o OpenStreetMap ainda o dá como ao serviço'));
  // A NAP station on one of its charge_points is the moderators' suggestion.
  w.db.sql.exec(`INSERT INTO stations (id, code, name, lat, lon, osm_ref, updated_at) VALUES ('CNT-1', NULL, 'Continente', 39.0, -9.0, 'node/32', 'x')`);
  const rows = await missingStationsWithPhotos(w.env as never);
  assert.deepEqual(rows.filter((r) => r.id === 'OSM-w3').map((r) => [r.suggest, r.lifecycle]), [['CNT-1', 'operating']]);
});
