// «Local» photos (src/categories.ts): a photo of a hub or station area as a
// whole. The overview is the location's main photo, behind its own static
// link; it never shows up as its station's main photo; points count on the
// location; a move out of «Local» clears it. On the real SQL (test/d1.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { tokenHash, type SessionUser } from '../src/auth.ts';
import { getStation } from '../src/data.ts';
import worker from '../src/index.ts';
import { getLocation } from '../src/locations.ts';
import { getPhoto } from '../src/photoapi.ts';
import { lostTargets } from '../src/mains.ts';
import { decide, queueHtml } from '../src/moderation.ts';
import { movePhoto } from '../src/move.ts';
import { movePlacePhotos, placePhotosHtml, promotePlaceMain, removePlacePhoto } from '../src/placephotos.ts';
import { awardApproval, type PointsDb } from '../src/points.ts';
import { chooseMain, publishMain, type PublishEnv } from '../src/publish.ts';
import { d1 } from './d1.ts';

const NOW = new Date('2026-11-29T12:00:00Z');
const HUB = 'HUB-w9';
const S = 'EZC-AMD-00051';
const S2 = 'EZC-AMD-00052';
const OVERVIEW = '11111111-2222-3333-4444-555555555555';
const ENTRANCE = '22222222-3333-4444-5555-666666666666';
const STATION_PHOTO = '33333333-4444-5555-6666-777777777777';
const MOD = { id: 'mod', name: 'Mo', role: 'moderator' } as SessionUser;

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

// A hub with two stations; an overview and an entrance of the hub (taken at
// the first station), and a photo of the first station in general.
function world() {
  const db = d1();
  db.sql.exec(`
    INSERT INTO locations (id, level, name, lat, lon, updated_at) VALUES ('${HUB}', 'hub', 'Centro', 38.5, -9.25, 'x');
    INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, updated_at, location_id) VALUES
      ('${S}', 'AMD-00051', 'EZC3', 'EZ', 'Posto', 38.5, -9.25, 'active', 'x', '${HUB}'),
      ('${S2}', 'AMD-00052', 'EZC3', 'EZ', 'Posto 2', 38.5, -9.25, 'active', 'x', '${HUB}');
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('mod', 1, 'Mo', 'moderator', 'x', 'x'), ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO photos (id, station_id, location_id, part, uploader_id, panoramax_set, panoramax_id, credit, status, created_at, approved_at) VALUES
      ('${OVERVIEW}', '${S}', '${HUB}', 'overview', 'ana', 's1', 'pic-1', 'Ana', 'published', 'x', '2026-11-29T10:00:00Z'),
      ('${ENTRANCE}', '${S2}', '${HUB}', 'entrance', 'ana', 's2', 'pic-2', 'Ana', 'published', 'x', '2026-11-29T10:01:00Z'),
      ('${STATION_PHOTO}', '${S}', NULL, NULL, 'ana', 's3', 'pic-3', 'Ana', 'published', 'x', '2026-11-29T10:02:00Z');
  `);
  const r2 = new Set<string>();
  const patches: unknown[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    if (url.endsWith('/hd.jpg')) return new Response(jpeg(2048, 1536));
    if (init?.method === 'PATCH') patches.push(JSON.parse(String(init.body)));
    // An approval sends the photo into a new gallery (src/galleries.ts).
    if (init?.method === 'POST' && url.endsWith('/api/upload_sets')) return Response.json({ id: 'gal-1' });
    if (init?.method === 'POST' && url.endsWith('/files')) return Response.json({ picture_id: 'pic-9' });
    return Response.json({});
  };
  const staged = (k: string) => (k.endsWith('main.jpg') ? jpeg(1024, 768) : jpeg(400, 300));
  const env = {
    DB: db, PANORAMAX_TOKEN: 'token', PANORAMAX_URL: 'https://pano.test',
    PICTURES: { async put(k: string) { r2.add(k); }, async delete(ks: string[]) { for (const k of ks) r2.delete(k); } },
    STAGING: { async get(k: string) { const b = staged(k); return { arrayBuffer: async () => b.buffer } as unknown; }, async delete() {} },
  } as unknown as PublishEnv;
  const row = (id: string) => ({ ...db.sql.prepare('SELECT station_id, evse_compact, kind, location_id, part FROM photos WHERE id = ?').get(id) });
  return { db, env, r2, patches, fetcher, row };
}

test('the overview becomes the location’s main photo, under its own static link', async () => {
  const w = world();
  assert.deepEqual(await publishMain(w.env, OVERVIEW, 'mod', w.fetcher, NOW), [HUB]);
  assert.deepEqual([...w.r2].sort(), [`${HUB}.full.jpg`, `${HUB}.jpg`, `${HUB}.thumb.jpg`]);
  // The entrance never is.
  assert.deepEqual(await publishMain(w.env, ENTRANCE, 'mod', w.fetcher, NOW), []);
  assert.deepEqual((await chooseMain(w.env, HUB, ENTRANCE, 'mod', w.fetcher, NOW)).targets, []);
  assert.deepEqual((await chooseMain(w.env, S, OVERVIEW, 'mod', w.fetcher, NOW)).targets, []);
});

test('the station page keeps its own main photo and gallery; the location page shows its photos', async () => {
  const w = world();
  await publishMain(w.env, OVERVIEW, 'mod', w.fetcher, NOW);
  const env = w.env as unknown as Parameters<typeof getStation>[0];
  const st = await getStation(env, S);
  assert.deepEqual(Object.keys(st!.mains), []);
  assert.deepEqual(st!.own.map((p) => p.id), [STATION_PHOTO]);
  // The location's main photo rides along, for the thumbnail under «Fica em».
  assert.equal(st!.station.location_photo_id, OVERVIEW);
  const loc = await getLocation(env as never, HUB);
  assert.equal(loc!.main?.photo_id, OVERVIEW);
  assert.deepEqual(loc!.photos.map((p) => [p.id, p.part]), [[ENTRANCE, 'entrance']]);
});

test('the API gives a location\'s main photo the location\'s static links, never its station\'s', async () => {
  const w = world();
  await publishMain(w.env, OVERVIEW, 'mod', w.fetcher, NOW);
  const { photo } = (await getPhoto(w.env as never, OVERVIEW)) as { photo: Record<string, any> };
  assert.equal(photo.isMain, true);
  assert.equal(photo.location, HUB);
  assert.equal(photo.sizes.thumb.url, `https://pictures.ocarroeletrico.com/${HUB}.thumb.jpg`);
  assert.equal(photo.sizes.full.url, `https://pictures.ocarroeletrico.com/${HUB}.full.jpg`);
});

test('points: the first photo of a location counts once for the location, whichever station', async () => {
  const w = world();
  const pdb = w.db as unknown as PointsDb;
  // Only the overview is published at first: it is the location's first photo.
  w.db.sql.exec(`
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('bea', 3, 'Bea', 'contributor', 'x', 'x');
    UPDATE photos SET status = 'pending', uploader_id = 'bea' WHERE id = '${ENTRANCE}';
  `);
  assert.deepEqual(await awardApproval(pdb, OVERVIEW, NOW), ['approved', 'first_photo']);
  // The entrance, taken at the other station, is the same target: not a first.
  w.db.sql.exec(`UPDATE photos SET status = 'published' WHERE id = '${ENTRANCE}'`);
  assert.deepEqual(await awardApproval(pdb, ENTRANCE, NOW), ['approved']);
  // The station's own photo is its own target.
  assert.deepEqual(await awardApproval(pdb, STATION_PHOTO, NOW), ['approved', 'first_photo']);
});

test('moving out of «Local» clears it and swaps the Panoramax tags', async () => {
  const w = world();
  await publishMain(w.env, OVERVIEW, 'mod', w.fetcher, NOW);
  const r = await movePhoto(w.env, MOD, OVERVIEW, { category: 'posto' }, w.fetcher, NOW);
  assert.ok('ok' in r);
  assert.deepEqual({ lost: r.lost, location: r.location, part: r.part }, { lost: [HUB], location: null, part: null });
  assert.deepEqual(w.row(OVERVIEW), { station_id: S, evse_compact: null, kind: 'photo', location_id: null, part: null });
  assert.ok(!w.r2.has(`${HUB}.jpg`));
  const tags = (w.patches.at(-1) as { semantics: { action: string; key: string; value: string }[] }).semantics;
  assert.deepEqual(tags.filter((t) => t.key === 'OlhaOPosto|location'), [{ action: 'delete', key: 'OlhaOPosto|location', value: HUB }]);
});

test('moving into «Local»: the station’s location, a part, and the location’s link', async () => {
  const w = world();
  const r = await movePhoto(w.env, MOD, STATION_PHOTO, { category: 'local', part: 'signs' }, w.fetcher, NOW);
  assert.ok('ok' in r);
  assert.deepEqual(w.row(STATION_PHOTO), { station_id: S, evse_compact: null, kind: 'photo', location_id: HUB, part: 'signs' });
  assert.deepEqual(r.published, []);
  const again = await movePhoto(w.env, MOD, STATION_PHOTO, { category: 'local', part: 'signs' }, w.fetcher, NOW);
  assert.deepEqual(again, { error: 'unchanged', status: 409 });
});

test('a location that lost its main photo offers its other overviews', async () => {
  const w = world();
  w.db.sql.exec(`
    INSERT INTO photos (id, station_id, location_id, part, uploader_id, credit, status, created_at, approved_at) VALUES
      ('44444444-5555-6666-7777-888888888888', '${S2}', '${HUB}', 'overview', 'ana', 'Ana', 'published', 'x', '2026-11-29T11:00:00Z');
    INSERT INTO selections (target, station_id, photo_id, chosen_at, lost_at) VALUES ('${HUB}', '${S}', '${OVERVIEW}', 'x', 'y');
  `);
  const lost = await lostTargets(w.env as never);
  assert.deepEqual(lost.map((l) => [l.target, l.photos.map((p) => p.id)]), [[HUB, ['44444444-5555-6666-7777-888888888888']]]);
});

test('the location page: its photos, the static link, and Panoramax allowed only when it loads from it', async () => {
  const w = world();
  await publishMain(w.env, OVERVIEW, 'mod', w.fetcher, NOW);
  const get = async () => worker.fetch(new Request(`https://olhaoposto.ocarroeletrico.com/locais/${HUB}`), { DB: w.db } as never, {} as never);
  const res = await get();
  const page = await res.text();
  assert.ok(page.includes(`pictures.ocarroeletrico.com/${HUB}.jpg`));
  assert.ok(page.includes('/api/pictures/pic-2/thumb.jpg'));
  assert.match(res.headers.get('content-security-policy') ?? '', /img-src 'self' https:\/\/panoramax\.ocarroeletrico\.com/);
  // The lightbox shows the main photo's own file, so it alone needs Panoramax.
  assert.match(page, /data-lb-src="https:\/\/panoramax\.ocarroeletrico\.com\/api\/pictures\/[^"/]+\/hd\.jpg"/);
  w.db.sql.exec(`UPDATE photos SET status = 'hidden' WHERE id = '${ENTRANCE}'`);
  assert.match((await get()).headers.get('content-security-policy') ?? '', /img-src 'self' https:\/\/panoramax\.ocarroeletrico\.com/);
  w.db.sql.exec(`UPDATE photos SET status = 'hidden' WHERE id = '${OVERVIEW}'`);
  assert.doesNotMatch((await get()).headers.get('content-security-policy') ?? '', /panoramax/);
});

test('the queue moves a photo to another station of the same location, never elsewhere', async () => {
  const { db, env, fetcher, row } = world();
  const PENDING = '44444444-5555-6666-7777-888888888888';
  const SITE = 'https://olhaoposto.ocarroeletrico.com';
  db.sql.exec(`
    INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, updated_at) VALUES
      ('EZC-PRT-00001', 'PRT-00001', 'EZC3', 'EZ', 'Longe', 41.1, -8.6, 'active', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('${await tokenHash('t')}', 'mod', 'x', '2999-01-01');
    INSERT INTO photos (id, station_id, uploader_id, panoramax_set, panoramax_id, credit, status, created_at) VALUES
      ('${PENDING}', '${S}', 'ana', 's4', 'pic-4', 'Ana', 'pending', 'x');`);
  const cookie = '__Host-oop_session=t';
  const html = await (await queueHtml('pt', new Request(`${SITE}/admin/fila`, { headers: { cookie } }), env as never, {})).text();
  assert.match(html, /<select id="station-[^"]+" name="station"><option value="EZC-AMD-00051" selected>Posto \(EZC-AMD-00051\)<\/option><option value="EZC-AMD-00052">Posto 2 \(EZC-AMD-00052\)<\/option><\/select>/);
  assert.doesNotMatch(html, /EZC-PRT-00001/);
  const post = (station: string) => decide(new Request(`${SITE}/admin/decidir`, {
    method: 'POST', headers: { origin: SITE, cookie },
    body: new URLSearchParams({ photo: PENDING, action: 'approve', lang: 'pt', category: 'posto', station }),
  }), env as never, fetcher, NOW);
  // Somewhere else: refused, nothing moved, still pending.
  assert.match((await post('EZC-PRT-00001')).headers.get('location') ?? '', /erro=move_other_place/);
  assert.equal(row(PENDING).station_id, S);
  // The other station of the hub: moved, then approved.
  const ok = await post(S2);
  assert.match(ok.headers.get('location') ?? '', /mudou=posto/);
  assert.equal(row(PENDING).station_id, S2);
  const st = db.sql.prepare('SELECT status FROM photos WHERE id = ?').get(PENDING) as { status: string };
  assert.equal(st.status, 'published');
});

test('«Fotos de um local ou posto»: a column per category, the main photos marked, several moved at once', async () => {
  const { db, env, fetcher, row } = world();
  const SITE = 'https://olhaoposto.ocarroeletrico.com';
  db.sql.exec(`
    INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, updated_at) VALUES
      ('EZC-PRT-00001', 'PRT-00001', 'EZC3', 'EZ', 'Longe', 41.1, -8.6, 'active', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES
      ('${await tokenHash('t')}', 'mod', 'x', '2999-01-01'), ('${await tokenHash('a')}', 'ana', 'x', '2999-01-01');
    INSERT INTO selections (target, station_id, photo_id, chosen_at) VALUES ('${HUB}', '${S}', '${OVERVIEW}', 'x');`);
  const get = (t: string, q: string) => placePhotosHtml('pt', new Request(`${SITE}/admin/fotos${q}`, { headers: { cookie: `__Host-oop_session=${t}` } }), env as never, {});
  assert.equal((await get('a', `?local=${HUB}`)).status, 403);
  const html = await (await get('t', `?local=${HUB}`)).text();
  assert.match(html, /<h3>Local \(2\)<\/h3>/);
  assert.match(html, /<h3>Posto \(1\)<\/h3>/);
  assert.match(html, /Principal de HUB-w9/);
  assert.match(html, /<option value="EZC-AMD-00052">Posto 2 \(EZC-AMD-00052\)<\/option>/);
  // The lookup form takes either code.
  assert.match(await (await get('t', `?id=${S2}`)).text(), /Fotos de Posto 2/);
  assert.match(await (await get('t', '?id=HUB-w404')).text(), /Não há nenhum posto ou local ativo/);

  const post = (fields: [string, string][]) => movePlacePhotos(new Request(`${SITE}/admin/fotos/mover`, {
    method: 'POST', headers: { origin: SITE, cookie: '__Host-oop_session=t' }, body: new URLSearchParams([['lang', 'pt'], ['place', `local:${HUB}`], ...fields]),
  }), env, fetcher, NOW);
  // Two photos to a station photo of the other station: both move.
  const r = await post([['photo', STATION_PHOTO], ['photo', ENTRANCE], ['category', 'posto'], ['station', S2]]);
  assert.equal(r.headers.get('location'), `/admin/fotos?local=${HUB}&movidas=2&falhadas=0`);
  assert.deepEqual([row(STATION_PHOTO).station_id, row(ENTRANCE).station_id, row(ENTRANCE).location_id], [S2, S2, null]);
  // Somewhere else: refused, counted, nothing moved.
  const far = await post([['photo', STATION_PHOTO], ['category', 'chapa'], ['station', 'EZC-PRT-00001']]);
  assert.match(far.headers.get('location') ?? '', /movidas=0&falhadas=1/);
  assert.equal(row(STATION_PHOTO).station_id, S2);
  assert.match((await post([['category', 'posto'], ['station', S2]])).headers.get('location') ?? '', /erro=none/);
});

test('«Tornar principal do local» on /admin/fotos: only an overview of the active location, only moderators', async () => {
  const { db, env, fetcher, r2 } = world();
  const SITE = 'https://olhaoposto.ocarroeletrico.com';
  const OTHER = '44444444-5555-6666-7777-888888888888';
  db.sql.exec(`
    INSERT INTO photos (id, station_id, location_id, part, uploader_id, panoramax_set, panoramax_id, credit, status, created_at, approved_at) VALUES
      ('${OTHER}', '${S2}', '${HUB}', 'overview', 'ana', 's4', 'pic-4', 'Ana', 'published', 'y', '2026-11-29T10:03:00Z');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES
      ('${await tokenHash('t')}', 'mod', 'x', '2999-01-01'), ('${await tokenHash('a')}', 'ana', 'x', '2999-01-01');`);
  await publishMain(env, OVERVIEW, 'mod', fetcher, NOW);
  const get = async (q: string) => (await placePhotosHtml('pt', new Request(`${SITE}/admin/fotos${q}`, { headers: { cookie: '__Host-oop_session=t' } }), env as never, {})).text();
  const html = await get(`?local=${HUB}`);
  // The other overview gets the button; the main one, the entrance and the station photo do not.
  assert.equal(html.match(/formaction="\/admin\/fotos\/principal"/g)?.length, 1);
  assert.ok(html.includes(`name="main" value="${OTHER}"`));

  const post = (cookie: string, main: string, origin = SITE) => promotePlaceMain(new Request(`${SITE}/admin/fotos/principal`, {
    method: 'POST', headers: { origin, cookie: `__Host-oop_session=${cookie}` }, body: new URLSearchParams({ lang: 'pt', place: `local:${HUB}`, main }),
  }), env, fetcher, NOW);
  assert.equal((await post('a', OTHER)).status, 403);
  assert.equal((await post('t', OTHER, 'https://evil.test')).status, 403);
  assert.match((await post('t', ENTRANCE)).headers.get('location') ?? '', /principal=photo/);
  assert.match((await post('t', STATION_PHOTO)).headers.get('location') ?? '', /principal=photo/);
  const sel = () => (db.sql.prepare('SELECT photo_id FROM selections WHERE target = ?').get(HUB) as { photo_id: string }).photo_id;
  assert.equal(sel(), OVERVIEW);
  // Not configured to purge in tests: the new main is in, the purge is pending.
  const ok = await post('t', OTHER);
  assert.equal(ok.headers.get('location'), `/admin/fotos?local=${HUB}&principal=cache`);
  assert.equal(sel(), OTHER);
  assert.ok(r2.has(`${HUB}.jpg`));
  assert.match(await get(`?local=${HUB}&principal=cache`), /É a nova foto principal do local/);
  // A dissolved location takes no new main photo.
  db.sql.exec(`UPDATE locations SET status = 'dissolved' WHERE id = '${HUB}'`);
  assert.match((await post('t', OVERVIEW)).headers.get('location') ?? '', /principal=photo/);
  assert.equal(sel(), OTHER);
});

test('«Remover» on /admin/fotos: a location photo, with a reason, only moderators', async () => {
  const { db, env: base, fetcher, r2 } = world();
  // A target counts as lost only once its cache is purged.
  const env = { ...base, CF_ZONE_ID: 'zone', CF_CACHE_PURGE_TOKEN: 'purge' };
  const SITE = 'https://olhaoposto.ocarroeletrico.com';
  db.sql.exec(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES
    ('${await tokenHash('t')}', 'mod', 'x', '2999-01-01'), ('${await tokenHash('a')}', 'ana', 'x', '2999-01-01');`);
  await publishMain(env, OVERVIEW, 'mod', fetcher, NOW);
  assert.ok(r2.has(`${HUB}.jpg`));
  const get = async (q: string) => (await placePhotosHtml('pt', new Request(`${SITE}/admin/fotos${q}`, { headers: { cookie: '__Host-oop_session=t' } }), env as never, {})).text();
  const html = await get(`?local=${HUB}`);
  // Location photos only, each with its own form outside the move form.
  assert.equal(html.match(/action="\/admin\/fotos\/remover"/g)?.length, 2);
  assert.ok(html.includes(`id="remove-${OVERVIEW}"`) && html.includes(`id="remove-${ENTRANCE}"`));
  assert.ok(!html.includes(`id="remove-${STATION_PHOTO}"`));
  const move = html.slice(html.indexOf('class="place-form"'));
  assert.ok(!move.slice(0, move.indexOf('</form>')).includes('<form'));
  assert.equal(html.match(/>Remover a principal<\/button>/g)?.length, 1);

  const post = (cookie: string, photo: string, reason: string, origin = SITE) => removePlacePhoto(new Request(`${SITE}/admin/fotos/remover`, {
    method: 'POST', headers: { origin, cookie: `__Host-oop_session=${cookie}` },
    body: new URLSearchParams({ lang: 'pt', place: `local:${HUB}`, photo, reason, note: 'antiga' }),
  }), env, fetcher, NOW);
  const photo = (id: string) => db.sql.prepare('SELECT status, refusal_reason, refusal_note FROM photos WHERE id = ?').get(id) as { status: string; refusal_reason: string | null; refusal_note: string | null };
  const to = async (r: Promise<Response>) => (await r).headers.get('location');
  assert.equal((await post('a', OVERVIEW, 'quality')).status, 403);
  assert.equal((await post('t', OVERVIEW, 'quality', 'https://evil.test')).status, 403);
  assert.equal(await to(post('t', OVERVIEW, '')), `/admin/fotos?local=${HUB}&removida=reason&foto=${OVERVIEW}`);
  assert.equal(await to(post('t', STATION_PHOTO, 'quality')), `/admin/fotos?local=${HUB}&removida=photo`);
  assert.equal(photo(OVERVIEW).status, 'published');
  assert.equal(photo(STATION_PHOTO).status, 'published');

  assert.equal(await to(post('t', OVERVIEW, 'quality')), `/admin/fotos?local=${HUB}&removida=ok`);
  assert.deepEqual({ ...photo(OVERVIEW) }, { status: 'removed', refusal_reason: 'quality', refusal_note: 'antiga' });
  assert.ok(!r2.has(`${HUB}.jpg`));
  assert.equal((await lostTargets(env))[0]?.target, HUB);
  const after = await get(`?local=${HUB}&removida=ok`);
  assert.match(after, /Foto removida\./);
  assert.ok(!after.includes(OVERVIEW));
  // A repeat finds nothing to remove.
  assert.equal(await to(post('t', OVERVIEW, 'quality')), `/admin/fotos?local=${HUB}&removida=photo`);
});

test('a removal that Panoramax refused can be repeated on /admin/fotos', async () => {
  const { db, env, fetcher } = world();
  const SITE = 'https://olhaoposto.ocarroeletrico.com';
  db.sql.exec(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('${await tokenHash('t')}', 'mod', 'x', '2999-01-01');
    UPDATE photos SET panoramax_id = 'pic-1' WHERE id = '${OVERVIEW}';`);
  const headers = { origin: SITE, cookie: '__Host-oop_session=t' };
  const get = async (path: string) => (await placePhotosHtml('pt', new Request(`${SITE}${path}`, { headers }), env as never, {})).text();
  const post = async (photo: string, reason: string, f: typeof fetcher) => (await removePlacePhoto(new Request(`${SITE}/admin/fotos/remover`, {
    method: 'POST', headers, body: new URLSearchParams({ lang: 'pt', place: `local:${HUB}`, photo, reason }),
  }), env, f, NOW)).headers.get('location')!;
  const status = (id: string) => (db.sql.prepare('SELECT status FROM photos WHERE id = ?').get(id) as { status: string }).status;
  const down = (async () => new Response('down', { status: 503 })) as unknown as typeof fetcher;

  const failed = await post(OVERVIEW, 'quality', down);
  assert.equal(failed, `/admin/fotos?local=${HUB}&removida=panoramax&foto=${OVERVIEW}`);
  assert.equal(status(OVERVIEW), 'hidden');
  // The page it lands on has the form again, and so does a retry without a reason.
  for (const path of [failed, await post(OVERVIEW, '', down)]) {
    const html = await get(path);
    assert.ok(html.includes(`id="remove-${OVERVIEW}"`) && html.includes(`form="remove-${OVERVIEW}"`));
    assert.match(html, /falta apagá-la no Panoramax/);
  }
  // Also when no published photo is left; never for a pending photo, or a
  // hidden one that is not of a location.
  db.sql.exec(`UPDATE photos SET status = 'hidden' WHERE id IN ('${ENTRANCE}', '${STATION_PHOTO}')`);
  assert.ok((await get(failed)).includes(`id="remove-${OVERVIEW}"`));
  assert.ok(!(await get(`/admin/fotos?local=${HUB}&foto=${STATION_PHOTO}`)).includes(`id="remove-${STATION_PHOTO}"`));
  assert.match(await post(STATION_PHOTO, 'quality', fetcher), /removida=photo$/);
  db.sql.exec(`UPDATE photos SET status = 'pending' WHERE id = '${ENTRANCE}'`);
  assert.match(await post(ENTRANCE, 'quality', fetcher), /removida=photo$/);
  assert.equal(status(ENTRANCE), 'pending');

  assert.match(await post(OVERVIEW, 'quality', fetcher), /removida=ok$/);
  assert.equal(status(OVERVIEW), 'removed');
  assert.ok(!(await get(failed)).includes(`id="remove-${OVERVIEW}"`));
});

test('the location page carries the hidden moderator link to its photos', async () => {
  const w = world();
  const res = await worker.fetch(new Request(`https://olhaoposto.ocarroeletrico.com/locais/${HUB}`), { DB: w.db } as never, {} as never);
  assert.match(await res.text(), new RegExp(`<p class="mod-link" hidden><a href="/admin/fotos\\?local=${HUB}">Moderar as fotos deste local</a></p>`));
});
