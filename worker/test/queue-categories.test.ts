// The categories in the moderation queue and the upload page: the filter,
// changing the category or socket before approving (movePhoto, then the
// approval), and the cards. On the real SQL (test/d1.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { tokenHash } from '../src/auth.ts';
import { categoryOf, categorySql } from '../src/categories.ts';
import { decide, queueHtml, queuePage, type QueueRow } from '../src/moderation.ts';
import type { PhotoEnv } from '../src/photos.ts';
import { uploadPage } from '../src/upload.ts';
import { d1 } from './d1.ts';
import { callList, fakePanoramax } from './pano.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const NOW = new Date('2026-11-29T12:00:00Z');
const PHOTO = '11111111-2222-3333-4444-555555555555';
const PLATE = '22222222-3333-4444-5555-666666666666';
const S = 'EZC-AMD-00051';
const SOCKET1 = 'PTEZCEAMD000511';
const SOCKET2 = 'PTEZCEAMD000512';

// One station with two sockets; a pending photo of the first socket and a
// pending rating plate, both still only in pictures-staging.
async function world(opts: { panoDown?: boolean } = {}) {
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, updated_at) VALUES
      ('${S}', 'AMD-00051', 'EZC3', 'EZ', 'Posto', 38.5, -9.25, 'active', 'x');
    INSERT INTO evses (station_id, point_id, evse_id, evse_compact, connector, max_kw, dc, updated_at) VALUES
      ('${S}', 'AMD-00051-1', 'PT*EZC*E*AMD*00051*1', '${SOCKET1}', 'T2', 22, 0, 'x'),
      ('${S}', 'AMD-00051-2', 'PT*EZC*E*AMD*00051*2', '${SOCKET2}', 'T2', 22, 0, 'x');
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('mod', 1, 'Mo', 'moderator', 'x', 'x'), ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('${await tokenHash('t')}', 'mod', 'x', '2999-01-01');
    INSERT INTO photos (id, station_id, evse_compact, kind, uploader_id, panoramax_set, panoramax_id, credit, status, created_at) VALUES
      ('${PHOTO}', '${S}', '${SOCKET1}', 'photo', 'ana', NULL, NULL, 'Ana', 'pending', '2026-11-29T10:00:00Z'),
      ('${PLATE}', '${S}', NULL, 'plate', 'ana', NULL, NULL, 'Ana', 'pending', '2026-11-29T10:05:00Z');
  `);
  const pano = fakePanoramax();
  if (opts.panoDown) pano.fail = () => 503;
  const calls = pano.calls;
  const fetcher = pano.fetch;
  const full = new Map([[`${PHOTO}/full.jpg`, new Uint8Array([1])], [`${PLATE}/full.jpg`, new Uint8Array([2])]]);
  const env = {
    DB: db, PANORAMAX_TOKEN: 'token', PANORAMAX_URL: 'https://pano.test',
    STAGING: { async get(k: string) { const b = full.get(k); return b ? { arrayBuffer: async () => b.buffer } : null; } },
  } as unknown as PhotoEnv;
  const photo = (id = PHOTO) => ({ ...db.sql.prepare('SELECT station_id, evse_compact, kind, status FROM photos WHERE id = ?').get(id) });
  const moves = () => db.sql.prepare('SELECT from_category, to_category, to_socket FROM photo_moves').all().map((r) => ({ ...r }));
  return { db, env, calls, fetcher, pano, photo, moves };
}

const post = (fields: Record<string, string>) =>
  new Request(`${SITE}/admin/decidir`, {
    method: 'POST', headers: { origin: SITE, cookie: '__Host-oop_session=t' }, body: new URLSearchParams({ lang: 'pt', ...fields }),
  });
const where = (r: Response) => r.headers.get('location') ?? '';

test('categorySql says what categoryOf says', () => {
  const db = d1();
  const rows = [
    { kind: 'plate', evse_compact: null, location_id: null }, { kind: 'plate', evse_compact: SOCKET1, location_id: null },
    { kind: 'photo', evse_compact: SOCKET1, location_id: null }, { kind: 'photo', evse_compact: '', location_id: null },
    { kind: 'photo', evse_compact: null, location_id: null }, { kind: 'photo', evse_compact: null, location_id: 'HUB-w9' },
    { kind: 'photo', evse_compact: null, location_id: '' },
  ];
  for (const r of rows) {
    const got = db.sql.prepare(`SELECT ${categorySql('p')} AS c FROM (SELECT ? AS kind, ? AS evse_compact, ? AS location_id) p`)
      .get(r.kind, r.evse_compact, r.location_id) as { c: string };
    assert.equal(got.c, categoryOf(r), JSON.stringify(r));
  }
});

test('queue: counts per category, the filter, and the socket choice', async () => {
  const w = await world();
  const get = (q = '') => queueHtml('pt', new Request(`${SITE}/admin/fila${q}`, { headers: { cookie: '__Host-oop_session=t' } }), w.env, {});
  const all = await (await get()).text();
  assert.ok(all.includes('Todas (2)') && all.includes('Tomada (1)') && all.includes('Chapa (1)') && all.includes('Posto (0)') && all.includes('Local (0)'));
  assert.ok(all.includes('/moderation.js'));
  // The socket photo has its socket selected among the station's two.
  assert.ok(all.includes(`<option value="${SOCKET1}" selected>PT*EZC*E*AMD*00051*1 · T2 · 22 kW</option>`));
  assert.ok(all.includes(`<option value="${SOCKET2}">`));
  const plates = await (await get('?categoria=chapa')).text();
  assert.ok(plates.includes(PLATE) && !plates.includes(`value="${PHOTO}"`));
  assert.ok(plates.includes('aria-current="page">Chapa (1)'));
  // Anything else is no filter.
  assert.ok((await (await get('?categoria=mapa')).text()).includes(`value="${PHOTO}"`));
});

test('approve as another category: moved first, then approved', async () => {
  const w = await world();
  const r = await decide(post({ photo: PHOTO, action: 'approve', category: 'chapa', socket: SOCKET1 }), w.env, w.fetcher, NOW);
  assert.match(where(r), /\?mudou=chapa&ok=approve$/);
  assert.deepEqual(w.photo(), { station_id: S, evse_compact: null, kind: 'plate', status: 'published' });
  assert.deepEqual(w.moves(), [{ from_category: 'tomada', to_category: 'chapa', to_socket: null }]);
  // Panoramax: nothing to tag while pending; the approval sends it into the
  // station's gallery, already as a plate.
  assert.deepEqual(callList(w.pano), ['POST /api/upload_sets', 'POST /api/upload_sets/set-1/files', 'POST /api/upload_sets/set-1/complete']);
  const pic = w.pano.pictures.get('pic-2')!;
  assert.equal(pic.name, `3-${PHOTO}.jpg`);
  assert.deepEqual(pic.semantics, [
    { key: 'OlhaOPosto|site', value: S }, { key: 'OlhaOPosto|author', value: 'Ana' }, { key: 'OlhaOPosto|kind', value: 'plate' },
  ]);
});

test('approve with another socket of the same station', async () => {
  const w = await world();
  const r = await decide(post({ photo: PHOTO, action: 'approve', category: 'tomada', socket: SOCKET2 }), w.env, w.fetcher, NOW);
  assert.match(where(r), /mudou=tomada/);
  assert.equal(w.photo().evse_compact, SOCKET2);
  assert.deepEqual(w.moves(), [{ from_category: 'tomada', to_category: 'tomada', to_socket: SOCKET2 }]);
});

test('approve as it is: no move', async () => {
  const w = await world();
  const r = await decide(post({ photo: PHOTO, action: 'approve', category: 'tomada', socket: SOCKET1 }), w.env, w.fetcher, NOW);
  assert.match(where(r), /\?ok=(approve|main)/);
  assert.ok(!where(r).includes('mudou'));
  assert.deepEqual(w.moves(), []);
  assert.equal(w.photo().status, 'published');
});

test('a move that fails approves nothing', async () => {
  const w = await world();
  const r = await decide(post({ photo: PHOTO, action: 'approve', category: 'tomada', socket: 'PTXXXE000' }), w.env, w.fetcher, NOW);
  assert.match(where(r), /erro=move_bad_target/);
  assert.deepEqual(w.photo(), { station_id: S, evse_compact: SOCKET1, kind: 'photo', status: 'pending' });
  assert.deepEqual(w.moves(), []);
  assert.deepEqual(w.calls, []);
});

test('moved, then Panoramax down: still in the queue, and the page says so', async () => {
  const w = await world({ panoDown: true });
  const r = await decide(post({ photo: PHOTO, action: 'approve', category: 'posto' }), w.env, w.fetcher, NOW);
  assert.match(where(r), /mudou=posto&erro=moved_panoramax/);
  assert.deepEqual(w.photo(), { station_id: S, evse_compact: null, kind: 'photo', status: 'pending' });
  const html = queuePage('pt', [], { moved: 'posto', error: 'moved_panoramax' });
  assert.ok(html.includes('Categoria mudada para Posto.') && html.includes('continua na fila'));
});

test('queuePage: the photo’s category checked, Tomada off without socket codes', () => {
  const row: QueueRow = {
    id: PHOTO, station_id: S, station_name: 'Posto', operator: 'EZ', evse_compact: null, kind: 'plate', credit: 'Ana',
    taken_at: null, exif_lat: null, exif_lon: null, distance_m: null, created_at: '2026-11-29T10:00:00Z',
  };
  const html = queuePage('pt', [row], {});
  assert.ok(html.includes('value="chapa" checked'));
  assert.ok(html.includes('value="tomada" disabled'));
  assert.ok(html.includes('id="queue-msg"') && html.includes('"approveAs":"Mudar para {name} e aprovar"'));
  assert.ok(!html.includes('<select id="socket-'));
});

test('uploadPage: four category cards, no default, «Local» hidden until the station is in one', () => {
  const page = uploadPage('pt', { user: { name: 'Ana' } as never, enabled: true, sending: true });
  assert.equal(page.match(/name="category"/g)?.length, 4);
  assert.ok(page.includes('<label class="choice cat-card" hidden><input type="radio" name="category" value="local"'));
  assert.equal(page.match(/name="part"/g)?.length, 3);
  assert.ok(!/name="category" value="\w+" checked/.test(page));
  assert.ok(page.includes('"effects":{"posto":'));
  assert.equal(uploadPage('en', { user: { name: 'Ana' } as never, enabled: true }).match(/name="category"/g)?.length, 4);
});
