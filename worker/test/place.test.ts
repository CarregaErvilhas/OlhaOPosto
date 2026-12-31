// «Gerir um sítio» for one station (src/placephotos.ts): its main photo, its
// plates, and the one rule for a main photo that leaves. The photos of a
// location are in test/local.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { tokenHash } from '../src/auth.ts';
import worker from '../src/index.ts';
import { syncMoveTags } from '../src/move.ts';
import { movePlacePhotos, promotePlaceMain, removePlacePhoto } from '../src/placephotos.ts';
import { chooseMain, drainPurgeQueue } from '../src/publish.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { d1 } from './d1.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const NOW = new Date('2026-11-27T12:00:00Z');
const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const S = '00000000-0000-0000-0000-00000000000c';
const P = '00000000-0000-0000-0000-00000000000d';
const L = '00000000-0000-0000-0000-00000000000e';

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
    INSERT INTO stations (id, code, name, lat, lon, source, status, updated_at) VALUES
      ('EZC-AMD-00051', 'AMD-00051', 'Amadora', 38.78, -9.22, 'nap', 'active', 'x');
    INSERT INTO evses (station_id, point_id, evse_id, evse_compact, connector, max_kw, status, dc, updated_at) VALUES
      ('EZC-AMD-00051', 'AMD-00051-1', 'PT*EZC*E*AMD*00051*1', 'PTEZCEAMD000511', 'CCS', 50, 'active', 1, 'x');
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('mod', 1, 'Mo', 'moderator', 'x', 'x'), ('tru', 2, 'Tu', 'trusted', 'x', 'x'), ('ana', 3, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES
      ('${await tokenHash('m')}', 'mod', 'x', '2999-01-01'), ('${await tokenHash('t')}', 'tru', 'x', '2999-01-01');
    INSERT INTO photos (id, station_id, evse_compact, panoramax_set, panoramax_id, credit, uploader_id, approved_by, status, approved_at, created_at) VALUES
      ('${A}', 'EZC-AMD-00051', NULL, 's1', 'pic-a', 'Ana', 'ana', 'mod', 'published', '2026-01-01', '2026-01-01'),
      ('${B}', 'EZC-AMD-00051', NULL, 's2', 'pic-b', 'Ana', 'ana', 'mod', 'published', '2026-02-01', '2026-02-01'),
      ('${S}', 'EZC-AMD-00051', 'PTEZCEAMD000511', 's3', 'pic-s', 'Ana', 'ana', 'mod', 'published', '2026-03-01', '2026-03-01');
    INSERT INTO photos (id, station_id, kind, panoramax_set, panoramax_id, credit, uploader_id, approved_by, status, approved_at, created_at) VALUES
      ('${P}', 'EZC-AMD-00051', 'plate', 's4', 'pic-p', 'Ana', 'ana', 'mod', 'published', '2026-04-01', '2026-04-01');
    INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at) VALUES
      ('EZC-AMD-00051', 'EZC-AMD-00051', '${A}', 'x', 'x');
  `);
  const r2 = new Map<string, number>();
  const staging = new Map<string, Uint8Array>();
  for (const id of [A, B, S, P, L]) {
    staging.set(`${id}/main.jpg`, jpeg(1024, 768));
    staging.set(`${id}/thumb.jpg`, jpeg(400, 300));
  }
  const fetcher = async (url: string) => (String(url).endsWith('/hd.jpg') ? new Response(jpeg(2048, 1536)) : new Response('{}'));
  const env = {
    DB: db, PANORAMAX_TOKEN: 'token', PANORAMAX_URL: 'https://pano.test',
    CF_ZONE_ID: 'zone', CF_CACHE_PURGE_TOKEN: 'purge' as string | undefined,
    PICTURES: { async head() { return null; }, async put(k: string) { r2.set(k, (r2.get(k) ?? 0) + 1); }, async delete(keys: string[]) { for (const k of keys) r2.delete(k); } },
    STAGING: { async get(k: string) { const b = staging.get(k); return b ? { arrayBuffer: async () => b.buffer } : null; }, async delete() {} },
  };
  return { db, env, r2, fetcher };
}

const cookie = (t: string) => `__Host-oop_session=${t}`;
const PLACE = 'EZC-AMD-00051';
const SOCKET = 'PTEZCEAMD000511';
const post = (path: string, fields: Record<string, string> | [string, string][], session = 'm') => new Request(`${SITE}/admin/fotos/${path}`, {
  method: 'POST',
  headers: { origin: SITE, cookie: cookie(session) },
  body: new URLSearchParams([['lang', 'pt'], ['place', `posto:${PLACE}`], ...(Array.isArray(fields) ? fields : Object.entries(fields))]),
});
type World = Awaited<ReturnType<typeof world>>;
const promote = (w: World, photo: string, session = 'm', fetcher: unknown = w.fetcher) => promotePlaceMain(post('principal', { photo }, session), w.env as never, fetcher as never, NOW);
const remove = (w: World, fields: Record<string, string>) => removePlacePhoto(post('remover', fields), w.env as never, w.fetcher as never, NOW);
const move = (w: World, fields: Record<string, string> | [string, string][], fetcher: unknown = w.fetcher) => movePlacePhotos(post('mover', fields), w.env as never, fetcher as never, NOW);
const to = (r: Response) => r.headers.get('location') ?? '';
const mainOf = (w: World, target = PLACE) =>
  (w.db.sql.prepare('SELECT photo_id FROM selections WHERE target = ? AND lost_at IS NULL').get(target) as { photo_id: string } | undefined)?.photo_id ?? null;
const photo = (w: World, id: string) => ({ ...w.db.sql.prepare('SELECT status, evse_compact, kind, refusal_reason FROM photos WHERE id = ?').get(id) }) as
  { status: string; evse_compact: string | null; kind: string; refusal_reason: string | null };

test('the page groups the photos by target, marks the main one, and is for moderators only', async () => {
  const w = await world();
  const ctx = { waitUntil() {} } as never;
  const get = (path: string, s: string) => worker.fetch(new Request(SITE + path, { headers: { cookie: cookie(s) } }), w.env as never, ctx);
  // The page each station had leads here.
  assert.equal(to(await get(`/admin/posto/${PLACE}`, 'm')), `/admin/fotos?posto=${PLACE}`);
  assert.equal(to(await get(`/en/admin/station/${PLACE}`, 'm')), `/en/admin/photos?posto=${PLACE}`);
  const res = await get(`/admin/fotos?posto=${PLACE}`, 'm');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const html = await res.text();
  const [, station, socket, plates] = html.split('<section class="card place-target">');
  assert.ok(station.includes('Posto: Amadora') && station.includes(A) && station.includes(B));
  // The main photo first, with its mark, once.
  assert.ok(station.indexOf(A) < station.indexOf(B));
  assert.equal(html.match(/<span class="chip warn">Principal<\/span>/g)?.length, 1);
  assert.ok(socket.includes('Tomada: PT*EZC*E*AMD*00051*1') && socket.includes(S) && socket.includes('Sem foto principal: escolhe uma.'));
  assert.ok(plates.includes(P) && plates.includes('Nunca são a foto principal.'));
  assert.equal((await get(`/admin/fotos?posto=${PLACE}`, 't')).status, 403);
  // By name too.
  const found = await (await get('/admin/fotos?id=amad', 'm')).text();
  assert.ok(found.includes(`href="/admin/fotos?posto=${PLACE}">Amadora</a>`));
});

test('make main: each photo of its own target, one at a time, moderators only', async () => {
  const w = await world();
  assert.match(to(await promote(w, B)), /&principal=ok$/);
  assert.equal(mainOf(w), B);
  // A socket photo is its socket's main one, never the station's.
  assert.match(to(await promote(w, S)), /&principal=ok$/);
  assert.deepEqual([mainOf(w), mainOf(w, SOCKET)], [B, S]);
  assert.match(to(await promotePlaceMain(post('principal', [['photo', A], ['photo', B]]), w.env as never, w.fetcher as never, NOW)), /erro=one$/);
  assert.match(to(await promotePlaceMain(post('principal', {}), w.env as never, w.fetcher as never, NOW)), /erro=none$/);
  assert.equal((await promote(w, A, 't')).status, 403);
  assert.equal(mainOf(w), B);
});

test('remove: a reason, and for the main photo the one that takes its place, in the same step', async () => {
  const w = await world();
  assert.match(to(await remove(w, { photo: B })), /removida=reason/);
  // The main photo, with another to choose: asked, and nothing done yet.
  const ask = await remove(w, { photo: A, reason: 'duplicate', note: 'antiga' });
  assert.equal(ask.status, 200);
  const html = await ask.text();
  assert.ok(html.includes('Que foto fica como principal de Amadora?') && html.includes(`name="heir:${PLACE}" value="${B}"`));
  assert.ok(html.includes('name="reason" value="duplicate"') && html.includes('name="note" value="antiga"'));
  // Only photos that can: not the one that goes, a socket's or a plate.
  for (const id of [A, S, P]) assert.ok(!html.includes(`name="heir:${PLACE}" value="${id}"`));
  assert.equal(photo(w, A).status, 'published');
  // Without the choice it asks again; a photo that cannot be the main one is no choice.
  assert.equal((await remove(w, { photo: A, reason: 'duplicate', confirmed: '1' })).status, 200);
  assert.equal((await remove(w, { photo: A, reason: 'duplicate', confirmed: '1', [`heir:${PLACE}`]: P })).status, 200);
  assert.equal(mainOf(w), A);
  const done = await remove(w, { photo: A, reason: 'duplicate', confirmed: '1', [`heir:${PLACE}`]: B });
  assert.match(to(done), /removida=ok$/);
  assert.equal(mainOf(w), B);
  assert.deepEqual([photo(w, A).status, photo(w, A).refusal_reason], ['removed', 'duplicate']);
  // The link never stopped having a photo.
  assert.ok(w.r2.has(`${PLACE}.jpg`));

  // The last one: a warning, then it goes and the target waits for another.
  const last = await (await remove(w, { photo: B, reason: 'quality' })).text();
  assert.ok(last.includes('não há outra foto para o lugar dela') && !last.includes('type="radio"'));
  assert.equal(photo(w, B).status, 'published');
  assert.match(to(await remove(w, { photo: B, reason: 'quality', confirmed: '1' })), /removida=ok$/);
  assert.equal(mainOf(w), null);
});

test('a successor that cannot be published stops the removal and the move', async () => {
  const w = await world();
  w.env.STAGING.get = async () => null;
  const heir = { confirmed: '1', [`heir:${PLACE}`]: B };
  assert.match(to(await remove(w, { photo: A, reason: 'quality', ...heir })), /principal=publish$/);
  assert.match(to(await move(w, { photo: A, category: 'chapa', station: PLACE, ...heir })), /principal=publish$/);
  assert.deepEqual([photo(w, A).status, photo(w, A).kind], ['published', 'photo']);
});

test('/api/v1/me says whether to show the moderators link, never cached', async () => {
  const w = await world();
  const ctx = { waitUntil() {} } as never;
  const me = async (h: Record<string, string>) => {
    const res = await worker.fetch(new Request(`${SITE}/api/v1/me`, { headers: h }), w.env as never, ctx);
    assert.match(res.headers.get('cache-control')!, /no-store/);
    return res.json() as Promise<{ moderator: boolean; role: string | null }>;
  };
  assert.deepEqual(await me({ cookie: cookie('m') }), { role: 'moderator', moderator: true });
  assert.deepEqual(await me({ cookie: cookie('t') }), { role: 'trusted', moderator: false });
  assert.deepEqual(await me({}), { role: null, moderator: false });
});

test('a rating plate can be removed and never made main', async () => {
  const w = await world();
  assert.match(to(await promote(w, P)), /principal=photo$/);
  assert.equal(mainOf(w), A);
  assert.match(to(await remove(w, { photo: P, reason: 'quality' })), /removida=ok$/);
});

test('the station page shows rating plates in their own gallery, not as photos', async () => {
  const w = await world();
  const ctx = { waitUntil() {} } as never;
  const html = await (await worker.fetch(new Request(`${SITE}/postos/EZC-AMD-00051`), w.env as never, ctx)).text();
  assert.ok(html.includes('id="plates-h">Chapas'));
  const plates = html.slice(html.indexOf('id="plates-h"'));
  assert.ok(plates.includes('/api/pictures/pic-p/thumb.jpg'));
  const more = html.slice(html.indexOf('id="more-h"'), html.indexOf('id="plates-h"'));
  assert.ok(more.includes('/api/pictures/pic-b/thumb.jpg') && !more.includes('pic-p'));
  const api = await (await worker.fetch(new Request(`${SITE}/api/v1/stations/EZC-AMD-00051`), w.env as never, ctx)).json() as { photos: { id: string; kind: string; socket: string | null }[] };
  assert.deepEqual(api.photos.map((p) => [p.id, p.kind, p.socket]), [[B, 'photo', null], [S, 'photo', 'PTEZCEAMD000511'], [P, 'plate', null]]);
});

test('move: to a socket or the plates, the Panoramax tags follow; the main photo only with a successor', async () => {
  const w = await world();
  const patches: { url: string; body: unknown }[] = [];
  let fail = false;
  const fetcher = async (url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      patches.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return new Response('{}', { status: fail ? 500 : 200 });
    }
    return w.fetcher(url);
  };
  const socket = { category: 'tomada', socket: SOCKET, station: PLACE };
  assert.match(to(await move(w, { photo: B, ...socket }, fetcher)), /movidas=1&falhadas=0$/);
  assert.equal(photo(w, B).evse_compact, SOCKET);
  assert.equal(patches[0].url, 'https://pano.test/api/pictures/pic-b');
  assert.deepEqual(patches[0].body, {
    semantics: [
      { action: 'delete', key: 'osm|ref:EU:EVSE', value: 'PT*EZC*E*AMD*00051*1' },
      { action: 'add', key: 'osm|ref:EU:EVSE', value: 'PT*EZC*E*AMD*00051*1' },
    ],
  });
  // B is now the socket's main photo (it had none), and S can take its place.
  const plate = { category: 'chapa', station: PLACE };
  assert.equal(mainOf(w, SOCKET), B);
  const ask = await (await move(w, { photo: B, ...plate }, fetcher)).text();
  assert.ok(ask.includes(`name="heir:${SOCKET}" value="${S}"`) && ask.includes('name="category" value="chapa"'));
  assert.match(to(await move(w, { photo: B, ...plate, confirmed: '1', [`heir:${SOCKET}`]: S }, fetcher)), /movidas=1/);
  assert.deepEqual([photo(w, B).evse_compact, photo(w, B).kind, mainOf(w, SOCKET)], [null, 'plate', S]);

  // «None of these»: the static link is left without a photo, on purpose.
  assert.match(to(await move(w, { photo: B, category: 'posto', station: PLACE }, fetcher)), /movidas=1/);
  assert.match(to(await move(w, { photo: A, ...plate, confirmed: '1', [`heir:${PLACE}`]: 'none' }, fetcher)), /movidas=1/);
  assert.equal(mainOf(w), null);

  // Both photos of a target together: there is nobody left to ask about.
  const both = await move(w, [['photo', S], ['photo', B], ['category', 'chapa'], ['station', PLACE]], fetcher);
  assert.ok((await both.text()).includes('não há outra foto para o lugar dela'));

  // Panoramax fails: D1 updates and photo_moves queues a retry for the cron.
  fail = true;
  assert.match(to(await move(w, { photo: P, category: 'posto', station: PLACE }, fetcher)), /movidas=1/);
  const tags = () => (w.db.sql.prepare('SELECT tags_synced_at FROM photo_moves WHERE photo_id = ? ORDER BY id DESC LIMIT 1').get(P) as { tags_synced_at: string | null }).tags_synced_at;
  assert.equal(tags(), null);
  fail = false;
  assert.equal(await syncMoveTags(w.env as never, fetcher as never), 1);
  assert.ok(tags());
  // Unknown socket.
  assert.match(to(await move(w, { photo: P, category: 'tomada', socket: 'PTNOPE1', confirmed: '1' }, fetcher)), /movidas=0&falhadas=1/);
});

test('a purge that fails is queued, told to the moderator, and retried by the cron until Cloudflare accepts', async () => {
  const w = await world();
  const purges: { files: string[] }[] = [];
  let cloudflare: 'down' | 'up' = 'down';
  const fetcher = async (url: string, init?: RequestInit) => {
    if (String(url).includes('/purge_cache')) {
      purges.push(JSON.parse(String(init!.body)));
      return cloudflare === 'up'
        ? new Response('{"success":true}')
        : new Response('{"success":false,"errors":[{"code":10000,"message":"Authentication error"}]}', { status: 403 });
    }
    return w.fetcher(url);
  };
  const errors: unknown[] = [];
  const log = console.error;
  console.error = (...a: unknown[]) => { errors.push(a.join(' ')); };
  try {
    const r = await promote(w, B, 'm', fetcher);
    assert.match(to(r), /principal=cache$/);
    // The swap itself went through: D1 and R2 have the new photo.
    assert.equal(w.db.sql.prepare('SELECT photo_id FROM selections WHERE target = ?').get('EZC-AMD-00051')!.photo_id, B);
    const queued = () => (w.db.sql.prepare('SELECT url, attempts, last_error FROM purge_queue ORDER BY url').all() as { url: string; attempts: number; last_error: string | null }[]);
    assert.deepEqual(queued().map((q) => q.url), [
      'https://pictures.ocarroeletrico.com/EZC-AMD-00051.full.jpg',
      'https://pictures.ocarroeletrico.com/EZC-AMD-00051.jpg',
      'https://pictures.ocarroeletrico.com/EZC-AMD-00051.thumb.jpg',
    ]);
    // Cloudflare's reason reaches the logs, never the token.
    assert.ok(errors.some((e) => String(e).includes('HTTP 403: 10000 Authentication error')));
    assert.ok(!errors.some((e) => String(e).includes('purge') && String(e).includes("'purge'")));

    // The cron: still down, the URLs stay with the error.
    assert.equal(await drainPurgeQueue(w.env as never, fetcher as never), 0);
    assert.equal(queued().length, 3);
    assert.ok(queued().every((q) => q.attempts === 1 && q.last_error!.includes('Authentication error')));
    // Up again: one request with the three URLs, and the queue empties.
    cloudflare = 'up';
    assert.equal(await drainPurgeQueue(w.env as never, fetcher as never), 3);
    assert.equal(queued().length, 0);
    assert.equal(purges.at(-1)!.files.length, 3);
    assert.equal(await drainPurgeQueue(w.env as never, fetcher as never), 0);

    // Without the purge secrets: queued as well, with the reason in the logs.
    w.env.CF_CACHE_PURGE_TOKEN = undefined;
    const r2 = await promote(w, A, 'm', fetcher);
    assert.match(to(r2), /principal=cache$/);
    // The API and the MCP tool get the reason, never the token.
    const chosen = await chooseMain(w.env as never, 'EZC-AMD-00051', B, 'mod', fetcher as never, NOW);
    assert.equal(chosen.cachePending, true);
    assert.match(chosen.cacheError!, /^not configured/);
    w.env.CF_CACHE_PURGE_TOKEN = 'purge';
    cloudflare = 'down';
    const refused = await chooseMain(w.env as never, 'EZC-AMD-00051', A, 'mod', fetcher as never, NOW);
    assert.equal(refused.cacheError, 'HTTP 403: 10000 Authentication error');
    cloudflare = 'up';
    const fine = await chooseMain(w.env as never, 'EZC-AMD-00051', B, 'mod', fetcher as never, NOW);
    assert.deepEqual(fine, { targets: ['EZC-AMD-00051'], cachePending: false });
    assert.equal(queued().length, 3);
    assert.ok(errors.some((e) => String(e).includes('not configured')));
  } finally {
    console.error = log;
  }
});

test('the purge queue migration queues every live static link once', () => {
  const db = d1();
  // Only the selections matter here.
  db.sql.exec('PRAGMA foreign_keys = OFF');
  db.sql.exec(`
    INSERT INTO selections (target, station_id, photo_id, chosen_by, chosen_at, published_at, lost_at) VALUES
      ('EZC-AMD-00051', 'EZC-AMD-00051', 'a', 'u', '2026-01-01', '2026-01-01', NULL),
      ('PTEZCEAMD000511', 'EZC-AMD-00051', 'b', 'u', '2026-01-01', '2026-01-01', NULL),
      ('EZC-AMD-00052', 'EZC-AMD-00052', 'c', 'u', '2026-01-01', NULL, '2026-01-02'),
      ('EZC-AMD-00053', 'EZC-AMD-00053', 'd', 'u', '2026-01-01', NULL, NULL);
  `);
  const sql = readFileSync(join(import.meta.dirname, '..', 'migrations', '0020_purge_queue.sql'), 'utf8');
  db.sql.exec(sql.slice(sql.indexOf('INSERT OR IGNORE')));
  const urls = (db.sql.prepare('SELECT url FROM purge_queue ORDER BY url').all() as { url: string }[]).map((r) => r.url);
  assert.deepEqual(urls, [
    'https://pictures.ocarroeletrico.com/EZC-AMD-00051.full.jpg',
    'https://pictures.ocarroeletrico.com/EZC-AMD-00051.jpg',
    'https://pictures.ocarroeletrico.com/EZC-AMD-00051.thumb.jpg',
    'https://pictures.ocarroeletrico.com/PTEZCEAMD000511.full.jpg',
    'https://pictures.ocarroeletrico.com/PTEZCEAMD000511.jpg',
    'https://pictures.ocarroeletrico.com/PTEZCEAMD000511.thumb.jpg',
  ]);
});

test('a socket photo that is also its station’s main one: one successor per link', async () => {
  const w = await world();
  w.db.sql.exec(`UPDATE selections SET photo_id = '${S}'; INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at) VALUES ('${SOCKET}', '${PLACE}', '${S}', 'x', 'x')`);
  const html = await (await remove(w, { photo: S, reason: 'quality' })).text();
  // The station can take A or B; the socket has nobody else.
  assert.ok(html.includes(`name="heir:${PLACE}" value="${A}"`) && html.includes(`name="heir:${PLACE}" value="${B}"`));
  assert.ok(!html.includes(`name="heir:${SOCKET}"`) && html.includes('Tomada PT*EZC*E*AMD*00051*1: não há outra foto'));
  assert.match(to(await remove(w, { photo: S, reason: 'quality', confirmed: '1', [`heir:${PLACE}`]: B })), /removida=ok$/);
  assert.deepEqual([mainOf(w), mainOf(w, SOCKET)], [B, null]);
});

test('successor handoff refuses to replace a main photo another moderator just chose', async () => {
  const w = await world();
  const C = '00000000-0000-0000-0000-00000000000f';
  w.db.sql.exec(`INSERT INTO photos (id, station_id, panoramax_set, panoramax_id, credit, uploader_id, approved_by, status, approved_at, created_at)
    VALUES ('${C}', '${PLACE}', 's5', 'pic-c', 'Ana', 'ana', 'mod', 'published', '2026-05-01', '2026-05-01')`);
  // Incumbent is A, but another moderator replaces it with C right before chooseMain runs.
  w.db.sql.exec(`UPDATE selections SET photo_id = '${C}', chosen_at = 'y', published_at = 'y' WHERE target = '${PLACE}'`);
  const stale = await chooseMain(w.env as never, PLACE, B, 'mod', w.fetcher as never, NOW, { replaces: A });
  assert.equal(stale.stale, true);
  assert.deepEqual(stale.targets, []);
  assert.equal(mainOf(w), C);
  // With the actual incumbent C, it succeeds.
  const ok = await chooseMain(w.env as never, PLACE, B, 'mod', w.fetcher as never, NOW, { replaces: C });
  assert.deepEqual(ok.targets, [PLACE]);
  assert.equal(mainOf(w), B);
});

test('when a removal fails after the successor is already published, the redirect says so', async () => {
  const w = await world();
  const failPano = async (url: string, init?: RequestInit) => (init?.method === 'DELETE' ? new Response('err', { status: 503 }) : w.fetcher(url));
  const res = await removePlacePhoto(post('remover', { photo: A, reason: 'duplicate', confirmed: '1', [`heir:${PLACE}`]: B }), w.env as never, failPano as never, NOW);
  assert.match(to(res), /removida=panoramax&foto=00000000-0000-0000-0000-00000000000a&principal=ok$/);
  assert.equal(mainOf(w), B);
  // Same when the successor's cache purge was queued.
  const w2 = await world();
  w2.env.CF_CACHE_PURGE_TOKEN = undefined;
  const failPano2 = async (url: string, init?: RequestInit) => (init?.method === 'DELETE' ? new Response('err', { status: 503 }) : w2.fetcher(url));
  const res2 = await removePlacePhoto(post('remover', { photo: A, reason: 'duplicate', confirmed: '1', [`heir:${PLACE}`]: B }), w2.env as never, failPano2 as never, NOW);
  assert.match(to(res2), /removida=panoramax&foto=00000000-0000-0000-0000-00000000000a&principal=cache$/);
});
