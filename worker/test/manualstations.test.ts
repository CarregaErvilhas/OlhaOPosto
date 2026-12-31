// Stations added by hand (Docs/arquitetura.md, *Postos adicionados
// manualmente*): the add page and action (src/addstation.ts), the public page,
// and the moderator queue that keeps, rejects or merges them (src/manualqueue.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addStationAction, addStationPage, manualStationId, presetNewStation } from '../src/addstation.ts';
import { keepManualStation, rejectManualStation } from '../src/manualqueue.ts';
import { movedToInbox } from '../src/inbox.ts';
import { getInbox } from './inbox.ts';
import { missingStationsWithPhotos, rekey } from '../src/aliases.ts';
import { getStation, listStations } from '../src/data.ts';
import { searchBody, stationBody } from '../src/bodies.ts';
import worker from '../src/index.ts';
import { homePage, searchPage, stationPage } from '../src/pages.ts';
import { uploadPage } from '../src/upload.ts';
import { tokenHash } from '../src/auth.ts';
import { d1 } from './d1.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const SESSION = '__Host-oop_session=t';
const ANA = '__Host-oop_session=a';
const post = (path: string, body: Record<string, string>, cookie = SESSION) =>
  new Request(SITE + path, { method: 'POST', headers: { origin: SITE, cookie }, body: new URLSearchParams(body) });
const get = (path: string, cookie = SESSION) => new Request(SITE + path, { headers: { cookie } });
// Where the page a decision used to go back to leads now.
const inboxQuery = (path: string) => new URL(movedToInbox(new URL(path, SITE))!, SITE).search;

async function seed(db: ReturnType<typeof d1>) {
  db.sql.exec(`
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('mod', 1, 'Mo', 'moderator', 'x', 'x'), ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES
      ('${await tokenHash('t')}', 'mod', 'x', '2999-01-01'), ('${await tokenHash('a')}', 'ana', 'x', '2999-01-01');
  `);
}

test('the add page: sign-in preserves ?nome= and pin coords, the map form escapes values and styles inputs', () => {
  const out = addStationPage('pt', { user: null, enabled: true, name: 'Continente', lat: 38.7, lon: -9.1 });
  assert.match(out, /\/auth\/osm\/login\?next=%2Fpostos%2Fadicionar%3Fnome%3DContinente%26lat%3D38\.7%26lon%3D-9\.1/);
  assert.match(out, /\/en\/stations\/add\?nome=Continente&amp;lat=38\.7&amp;lon=-9\.1/);
  assert.doesNotMatch(out, /addstation\.js/);
  const inn = addStationPage('en', {
    user: { id: 'ana', name: 'Ana', role: 'contributor' }, enabled: true, name: '<b>X</b>',
  });
  assert.match(inn, /class="add-station-form"/);
  assert.match(inn, /id="place-near"/);
  assert.match(inn, /id="pin-center"/);
  assert.match(inn, /id="add-map"/);
  assert.match(inn, /addstation\.js/);
  assert.match(inn, /&lt;b&gt;X&lt;\/b&gt;/);
  assert.doesNotMatch(inn, /<b>X<\/b>/);
});

test('the search and upload pages offer the way to add a missing station', () => {
  assert.match(searchPage('pt', 'continente', [], 20), /\/postos\/adicionar\?nome=continente/);
  assert.match(searchPage('en', 'continente', null, 20), /\/en\/stations\/add\?nome=continente/);
  const up = uploadPage('pt', { user: { name: 'Ana', role: 'contributor' }, enabled: true, sending: false });
  assert.match(up, /id="station-add"/);
  assert.match(up, /\/postos\/adicionar/);
});

test('routes: the add page is a page, not a station id; the queue needs sign-in', async () => {
  const env = { DB: d1() };
  const fetch = (path: string) => worker.fetch(new Request(SITE + path), env as never, {} as never);
  for (const path of ['/postos/adicionar', '/en/stations/add']) {
    const res = await fetch(path);
    assert.equal(res.status, 200);
    // Sign-in is off in the test env: the page says so instead of the form.
    assert.match(await res.text(), /add-station-form|not available yet|não está disponível/);
  }
  const admin = await fetch('/admin/postos-manuais');
  assert.equal(admin.status, 302);
  assert.equal(admin.headers.get('location'), '/admin/fila?tipo=postos');
  assert.equal((await fetch('/admin/fila?tipo=postos')).headers.get('location'), '/auth/osm/login?next=%2Fadmin%2Ffila%3Ftipo%3Dpostos');
});

test('manualStationId is ours, upper case, and never a NAP or OSM id', () => {
  assert.equal(manualStationId('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'), 'MAN-AAAAAAAABB');
  assert.match(manualStationId(), /^MAN-[0-9A-F]{10}$/);
});

test('add a station: validates and redirects to upload with a draft, without writing to D1', async () => {
  const db = d1();
  await seed(db);
  const res = await addStationAction(post('/postos/adicionar', {
    lang: 'pt', name: '  Posto   Novo ', ref: 'AMD-00051', lat: '38.7', lon: '-9.1',
  }, ANA), { DB: db } as never, new Date('2026-12-12T10:00:00Z'));
  assert.equal(res.status, 303);
  const loc = new URL(res.headers.get('location')!, SITE);
  assert.equal(loc.pathname, '/enviar');
  assert.equal(loc.searchParams.get('novo'), '1');
  assert.equal(loc.searchParams.get('nome'), 'Posto Novo');
  assert.equal(loc.searchParams.get('ref'), 'AMD-00051');
  assert.equal(loc.searchParams.get('lat'), '38.7');
  assert.equal(loc.searchParams.get('lon'), '-9.1');
  // Nothing written to D1 until a photo is actually submitted.
  assert.equal(db.sql.prepare('SELECT COUNT(*) AS n FROM stations').get()!.n, 0);
  assert.equal(db.sql.prepare(`SELECT value FROM import_state WHERE key = 'manual_changed'`).get(), undefined);
  // The upload page parses the draft, renders the banner, and preserves params in login/switch links.
  const draft = presetNewStation(loc.searchParams);
  assert.deepEqual(draft, { name: 'Posto Novo', ref: 'AMD-00051', lat: 38.7, lon: -9.1 });
  const up = uploadPage('pt', { user: { name: 'Ana', role: 'contributor' }, enabled: true, sending: true, newStation: draft });
  assert.match(up, /id="new-station-banner"[^>]*>/);
  assert.doesNotMatch(up, /id="new-station-banner"[^>]*hidden/);
  assert.match(up, /Posto Novo/);
  assert.match(up, /\/en\/upload\?novo=1/);
  // Invalid draft params (outside Portugal or missing name) are dropped.
  assert.equal(presetNewStation(new URLSearchParams({ novo: '1', nome: 'X', lat: '48.8', lon: '2.3' })), null);
  assert.equal(presetNewStation(new URLSearchParams({ novo: '1', lat: '38.7', lon: '-9.1' })), null);
});

test('add a station: signed out goes to sign-in; bad name, no pin and a pin outside Portugal are refused', async () => {
  const db = d1();
  await seed(db);
  const out = await addStationAction(post('/postos/adicionar', { lang: 'pt', name: 'X', lat: '38.7', lon: '-9.1' }, ''), { DB: db } as never);
  assert.equal(out.status, 303);
  assert.match(out.headers.get('location')!, /^\/auth\/osm\/login/);
  const env = { DB: db } as never;
  const noName = await addStationAction(post('/postos/adicionar', { lang: 'pt', lat: '38.7', lon: '-9.1' }), env);
  assert.match(noName.headers.get('location')!, /erro=name/);
  assert.match(noName.headers.get('location')!, /lat=38\.7&lon=-9\.1/);
  const noPin = await addStationAction(post('/postos/adicionar', { lang: 'en', name: 'X' }), env);
  assert.match(noPin.headers.get('location')!, /^\/en\/stations\/add\?.*erro=coords/);
  const blankPin = await addStationAction(post('/postos/adicionar', { lang: 'pt', name: 'X', lat: '  ', lon: '  ' }), env);
  assert.match(blankPin.headers.get('location')!, /erro=coords/);
  const outside = await addStationAction(post('/postos/adicionar', { lang: 'pt', name: 'X', lat: '48.8', lon: '2.3' }), env);
  assert.match(outside.headers.get('location')!, /erro=outside/);
  assert.equal(db.sql.prepare('SELECT COUNT(*) AS n FROM stations').get()!.n, 0);
});

test('add a station: at most ten a day per person, and hitting the cap does not bump manual_changed', async () => {
  const db = d1();
  await seed(db);
  for (let i = 0; i < 10; i++) {
    db.sql.exec(`INSERT INTO stations (id, name, lat, lon, source, status, added_by, added_at, updated_at)
      VALUES ('MAN-000000000${i}', 'S${i}', 38.7, -9.1, 'manual', 'active', 'ana', '2026-12-12T01:00:00Z', 'x')`);
  }
  const res = await addStationAction(post('/postos/adicionar', { lang: 'pt', name: 'Mais', lat: '38.7', lon: '-9.1' }, ANA),
    { DB: db } as never, new Date('2026-12-12T10:00:00Z'));
  assert.match(res.headers.get('location')!, /erro=limit/);
  assert.match(res.headers.get('location')!, /nome=Mais/);
  assert.equal(db.sql.prepare(`SELECT value FROM import_state WHERE key = 'manual_changed'`).get(), undefined);
});

test('add a station: a D1 error on the daily-cap check preserves the form with erro=failed', async () => {
  const db = d1();
  await seed(db);
  const realPrepare = db.prepare.bind(db);
  const brokenDb = Object.assign(Object.create(Object.getPrototypeOf(db)), db, {
    prepare(sql: string) {
      if (sql.includes('FROM stations')) {
        return { bind() { return { async first() { throw new Error('D1 read failed'); } }; } };
      }
      return realPrepare(sql);
    },
  });
  const res = await addStationAction(post('/postos/adicionar', {
    lang: 'pt', name: 'Posto Erro', ref: 'REF-1', lat: '38.7', lon: '-9.1',
  }, ANA), { DB: brokenDb } as never, new Date('2026-12-12T10:00:00Z'));
  assert.equal(res.status, 303);
  const loc = new URL(res.headers.get('location')!, SITE);
  assert.equal(loc.pathname, '/postos/adicionar');
  assert.equal(loc.searchParams.get('erro'), 'failed');
  assert.equal(loc.searchParams.get('nome'), 'Posto Erro');
  assert.equal(loc.searchParams.get('ref'), 'REF-1');
  assert.equal(loc.searchParams.get('lat'), '38.7');
  assert.equal(loc.searchParams.get('lon'), '-9.1');
});

test('the manual queue: moderators see the stations and a suggestion; others get 403', async () => {
  const db = d1();
  await seed(db);
  db.sql.exec(`
    INSERT INTO stations (id, name, codes, lat, lon, source, status, added_by, added_at, updated_at) VALUES
      ('MAN-AAAAAAAAAA', 'Posto Novo', 'AMD-00051', 38.7, -9.1, 'manual', 'active', 'ana', '2026-12-12T01:00:00Z', 'x');
    INSERT INTO stations (id, code, name, lat, lon, source, status, updated_at) VALUES
      ('EZC-AMD-00051', 'AMD-00051', 'NAP Perto', 38.7002, -9.1002, 'nap', 'active', 'x');
  `);
  const res = await getInbox({ DB: db }, SESSION.split('=')[1], '?tipo=postos');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /MAN-AAAAAAAAAA/);
  assert.match(html, /Posto Novo/);
  assert.match(html, /Manter o posto/);
  assert.match(html, /EZC-AMD-00051/); // the suggestion
  // A merge that rekey refused says why here too.
  const refused = await getInbox({ DB: db }, SESSION.split('=')[1], inboxQuery('/admin/postos-manuais?erro=missing'));
  assert.match(await refused.text(), /Posto de destino não encontrado/);
  const denied = await getInbox({ DB: db }, ANA.split('=')[1], '?tipo=postos', undefined, undefined, 'en');
  assert.equal(denied.status, 403);
});

test('keeping a manual station takes it out of the queue', async () => {
  const db = d1();
  await seed(db);
  db.sql.exec(`INSERT INTO stations (id, name, lat, lon, source, status, added_by, added_at, updated_at)
    VALUES ('MAN-AAAAAAAAAA', 'Posto Novo', 38.7, -9.1, 'manual', 'active', 'ana', '2026-12-12T01:00:00Z', 'x')`);
  const res = await keepManualStation(post('/admin/postos-manuais/manter', { lang: 'pt', id: 'MAN-AAAAAAAAAA' }),
    { DB: db } as never, new Date('2026-12-12T11:00:00Z'));
  assert.match(res.headers.get('location')!, /ok=kept/);
  const row = db.sql.prepare('SELECT reviewed_at, reviewed_by FROM stations WHERE id = ?').get('MAN-AAAAAAAAAA') as Record<string, unknown>;
  assert.deepEqual({ ...row }, { reviewed_at: '2026-12-12T11:00:00.000Z', reviewed_by: 'mod' });
  const again = await keepManualStation(post('/admin/postos-manuais/manter', { lang: 'pt', id: 'MAN-AAAAAAAAAA' }),
    { DB: db } as never, new Date('2026-12-12T11:01:00Z'));
  assert.match(again.headers.get('location')!, /erro=stale/);
});

test('rejecting a manual station hides it and refuses its pending photos', async () => {
  const db = d1();
  await seed(db);
  const P = '22222222-2222-2222-2222-222222222222';
  db.sql.exec(`
    INSERT INTO stations (id, name, lat, lon, source, status, added_by, added_at, updated_at)
      VALUES ('MAN-AAAAAAAAAA', 'Posto Novo', 38.7, -9.1, 'manual', 'active', 'ana', '2026-12-12T01:00:00Z', 'x');
    INSERT INTO photos (id, station_id, uploader_id, credit, status, created_at)
      VALUES ('${P}', 'MAN-AAAAAAAAAA', 'ana', 'Ana', 'pending', '2026-12-12T01:00:00Z');
  `);
  const res = await rejectManualStation(post('/admin/postos-manuais/rejeitar', { lang: 'pt', id: 'MAN-AAAAAAAAAA' }),
    { DB: db } as never, async () => new Response('{}'), new Date('2026-12-12T11:00:00Z'));
  assert.match(res.headers.get('location')!, /ok=rejected&fotos=1/);
  assert.equal(db.sql.prepare('SELECT status FROM stations WHERE id = ?').get('MAN-AAAAAAAAAA')!.status, 'rejected');
  assert.equal(db.sql.prepare('SELECT status FROM photos WHERE id = ?').get(P)!.status, 'removed');
  assert.equal(db.sql.prepare(`SELECT value FROM import_state WHERE key = 'manual_changed'`).get()!.value, '1');
  assert.equal(await getStation({ DB: db as never }, 'MAN-AAAAAAAAAA'), null);
});

test('a manual station with a published photo is not rejected until it is removed', async () => {
  const db = d1();
  await seed(db);
  db.sql.exec(`
    INSERT INTO stations (id, name, lat, lon, source, status, added_by, added_at, updated_at)
      VALUES ('MAN-BBBBBBBBBB', 'Posto Novo', 38.7, -9.1, 'manual', 'active', 'ana', '2026-12-12T01:00:00Z', 'x');
    INSERT INTO photos (id, station_id, uploader_id, credit, status, approved_at, created_at)
      VALUES ('44444444-4444-4444-4444-444444444444', 'MAN-BBBBBBBBBB', 'ana', 'Ana', 'published', '2026-12-12', '2026-12-12');
  `);
  const res = await rejectManualStation(post('/admin/postos-manuais/rejeitar', { lang: 'pt', id: 'MAN-BBBBBBBBBB' }),
    { DB: db } as never, async () => new Response('{}'), new Date('2026-12-12T11:00:00Z'));
  assert.match(res.headers.get('location')!, /erro=photos/);
  assert.equal(db.sql.prepare('SELECT status FROM stations WHERE id = ?').get('MAN-BBBBBBBBBB')!.status, 'active');
  // A blocked reject does not bump the map's manual_changed marker.
  assert.equal(db.sql.prepare(`SELECT value FROM import_state WHERE key = 'manual_changed'`).get(), undefined);
});

test('merging a manual station into the NAP station that appeared moves its photos, sets reviewed_* and aliases the id', async () => {
  const db = d1();
  await seed(db);
  const P = '33333333-3333-3333-3333-333333333333';
  db.sql.exec(`
    INSERT INTO stations (id, name, lat, lon, source, status, added_by, added_at, updated_at) VALUES
      ('MAN-AAAAAAAAAA', 'Posto Novo', 38.7, -9.1, 'manual', 'active', 'ana', '2026-12-12T01:00:00Z', 'x');
    INSERT INTO stations (id, code, name, lat, lon, source, status, updated_at) VALUES
      ('EZC-AMD-00051', 'AMD-00051', 'NAP Perto', 38.7, -9.1, 'nap', 'active', 'x');
    INSERT INTO photos (id, station_id, uploader_id, credit, status, approved_at, created_at)
      VALUES ('${P}', 'MAN-AAAAAAAAAA', 'ana', 'Ana', 'published', '2026-12-12', '2026-12-12');
  `);
  const res = await rekey(post('/admin/rekey', { old: 'MAN-AAAAAAAAAA', new: 'EZC-AMD-00051', lang: 'pt', back: 'manual' }),
    { DB: db, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 'c' } as never, new Date('2026-12-12T12:00:00Z'),
    async () => new Response('{}'));
  assert.equal(res.headers.get('location'), '/admin/postos-manuais?ok=merged');
  assert.equal(db.sql.prepare('SELECT station_id FROM photos WHERE id = ?').get(P)!.station_id, 'EZC-AMD-00051');
  const merged = db.sql.prepare('SELECT status, reviewed_by, reviewed_at FROM stations WHERE id = ?').get('MAN-AAAAAAAAAA') as Record<string, unknown>;
  assert.deepEqual({ ...merged }, { status: 'merged', reviewed_by: 'mod', reviewed_at: '2026-12-12T12:00:00.000Z' });
  assert.deepEqual(db.sql.prepare('SELECT old_id, new_id FROM station_aliases').all().map((r) => [r.old_id, r.new_id]),
    [['MAN-AAAAAAAAAA', 'EZC-AMD-00051']]);
});

test('keeping a manual station with an approved photo publishes it as main right away', async () => {
  const db = d1();
  await seed(db);
  const P = '55555555-5555-5555-5555-555555555555';
  db.sql.exec(`
    INSERT INTO stations (id, name, lat, lon, source, status, added_by, added_at, updated_at) VALUES
      ('MAN-CCCCCCCCCC', 'Posto Foto', 38.7, -9.1, 'manual', 'active', 'ana', '2026-12-12T01:00:00Z', 'x');
    INSERT INTO photos (id, station_id, uploader_id, credit, status, panoramax_id, approved_at, created_at)
      VALUES ('${P}', 'MAN-CCCCCCCCCC', 'ana', 'Ana', 'published', 'pano-1', '2026-12-12T02:00:00Z', '2026-12-12T01:00:00Z');
  `);
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const staged = new Map<string, Uint8Array>([
    [`${P}/main.jpg`, jpeg], [`${P}/thumb.jpg`, jpeg], [`${P}/full.jpg`, jpeg],
  ]);
  const published = new Map<string, Uint8Array>();
  const env = {
    DB: db,
    STAGING: { get: async (k: string) => (staged.has(k) ? { arrayBuffer: async () => staged.get(k)!.buffer } : null) },
    PICTURES: { async head() { return null; }, put: async (k: string, b: Uint8Array) => { published.set(k, b); } },
  };
  const res = await keepManualStation(post('/admin/postos-manuais/manter', { lang: 'pt', id: 'MAN-CCCCCCCCCC' }),
    env as never, new Date('2026-12-12T11:00:00Z'), async () => new Response('{}'));
  assert.match(res.headers.get('location')!, /ok=kept/);
  const sel = db.sql.prepare('SELECT target, photo_id, published_at FROM selections WHERE target = ?').get('MAN-CCCCCCCCCC') as Record<string, unknown>;
  assert.equal(sel.photo_id, P);
  assert.ok(sel.published_at);
  assert.ok(published.has('MAN-CCCCCCCCCC.jpg'));
});

test('keeping a manual station reports when publishing its main photo fails and links to manual selection', async () => {
  const db = d1();
  await seed(db);
  const P = '77777777-7777-7777-7777-777777777777';
  db.sql.exec(`
    INSERT INTO stations (id, name, lat, lon, source, status, added_by, added_at, updated_at) VALUES
      ('MAN-DDDDDDDDDD', 'Posto Falha', 38.7, -9.1, 'manual', 'active', 'ana', '2026-12-12T01:00:00Z', 'x');
    INSERT INTO photos (id, station_id, uploader_id, credit, status, panoramax_id, approved_at, created_at)
      VALUES ('${P}', 'MAN-DDDDDDDDDD', 'ana', 'Ana', 'published', 'pano-2', '2026-12-12T02:00:00Z', '2026-12-12T01:00:00Z');
  `);
  // Missing staged files cause publishMain to throw.
  const env = {
    DB: db,
    STAGING: { get: async () => null },
    PICTURES: { async head() { return null; }, put: async () => {} },
  };
  const res = await keepManualStation(post('/admin/postos-manuais/manter', { lang: 'pt', id: 'MAN-DDDDDDDDDD' }),
    env as never, new Date('2026-12-12T11:00:00Z'), async () => new Response('{}'));
  const loc = res.headers.get('location')!;
  assert.match(loc, /ok=kept/);
  assert.match(loc, /sem_link=1/);
  assert.match(loc, /posto=MAN-DDDDDDDDDD/);
  const pageRes = await getInbox({ DB: db }, SESSION.split('=')[1], inboxQuery(loc));
  const html = await pageRes.text();
  assert.match(html, /não foi possível publicar a foto principal/);
  assert.match(html, /\/admin\/fotos\?posto=MAN-DDDDDDDDDD/);
});

test('keeping a manual station when publishMain returns empty without a live main reports incomplete publication', async () => {
  const db = d1();
  await seed(db);
  const P = '88888888-8888-8888-8888-888888888888';
  db.sql.exec(`
    INSERT INTO stations (id, name, lat, lon, source, status, added_by, added_at, updated_at) VALUES
      ('MAN-EEEEEEEEEE', 'Posto Claim', 38.7, -9.1, 'manual', 'active', 'ana', '2026-12-12T01:00:00Z', 'x');
    INSERT INTO photos (id, station_id, uploader_id, credit, status, panoramax_id, approved_at, created_at)
      VALUES ('${P}', 'MAN-EEEEEEEEEE', 'ana', 'Ana', 'published', 'pano-3', '2026-12-12T02:00:00Z', '2026-12-12T01:00:00Z');
  `);
  // Without STAGING/PICTURES, publishMain returns [] without throwing and no live main exists.
  const res = await keepManualStation(post('/admin/postos-manuais/manter', { lang: 'pt', id: 'MAN-EEEEEEEEEE' }),
    { DB: db } as never, new Date('2026-12-12T11:00:00Z'), async () => new Response('{}'));
  const loc = res.headers.get('location')!;
  assert.match(loc, /ok=kept/);
  assert.match(loc, /sem_link=1/);
  assert.match(loc, /posto=MAN-EEEEEEEEEE/);
});

test('manual queue: lowercase ref and full station id suggestions, OSM coords link, rejected count notice, and published photo link', async () => {
  const db = d1();
  await seed(db);
  db.sql.exec(`
    INSERT INTO stations (id, name, codes, lat, lon, source, status, added_by, added_at, updated_at) VALUES
      ('MAN-1111111111', 'Posto Lower', 'amd-00051', 41.0, -8.0, 'manual', 'active', 'ana', '2026-12-12T01:00:00Z', 'x'),
      ('MAN-2222222222', 'Posto FullId', 'ezc-amd-00051', 41.5, -8.5, 'manual', 'active', 'ana', '2026-12-12T02:00:00Z', 'x'),
      ('MAN-3333333333', 'Posto OsmRef', 'osm-W999', 41.8, -8.8, 'manual', 'active', 'ana', '2026-12-12T03:00:00Z', 'x');
    INSERT INTO stations (id, code, name, lat, lon, source, status, updated_at) VALUES
      ('EZC-AMD-00051', 'AMD-00051', 'NAP Longe', 38.7, -9.1, 'nap', 'active', 'x'),
      ('OSM-w999', NULL, 'OSM Longe', 38.8, -9.2, 'osm', 'active', 'x');
    INSERT INTO photos (id, station_id, uploader_id, credit, status, approved_at, created_at)
      VALUES ('66666666-6666-6666-6666-666666666666', 'MAN-2222222222', 'ana', 'Ana', 'published', '2026-12-12', '2026-12-12');
  `);
  const res = await getInbox({ DB: db }, SESSION.split('=')[1], inboxQuery('/admin/postos-manuais?ok=rejected&fotos=2'));
  const html = await res.text();
  assert.match(html, /2 fotos por aprovar recusadas/);
  assert.match(html, /openstreetmap\.org\/\?mlat=41&amp;mlon=-8/);
  assert.equal((html.match(/value="EZC-AMD-00051"/g) ?? []).length, 2);
  assert.match(html, /value="OSM-w999"/);
  assert.match(html, /\/admin\/fotos\?posto=MAN-2222222222/);
});

test('API, sitemap, comments, search and recent list reflect manual station state', async () => {
  const db = d1();
  await seed(db);
  db.sql.exec(`
    INSERT INTO stations (id, name, codes, lat, lon, source, status, added_by, added_at, reviewed_at, updated_at) VALUES
      ('MAN-PEND000001', 'Pendente', 'REF-1', 38.7, -9.1, 'manual', 'active', 'ana', '2026-12-12T01:00:00Z', NULL, '2026-12-12T01:00:00Z'),
      ('MAN-KEPT000002', 'Mantido', NULL, 38.7, -9.1, 'manual', 'active', 'ana', '2026-12-12T01:00:00Z', '2026-12-12T02:00:00Z', '2026-12-12T02:00:00Z'),
      ('MAN-REJ0000003', 'Recusado', NULL, 38.7, -9.1, 'manual', 'rejected', 'ana', '2026-12-12T01:00:00Z', '2026-12-12T02:00:00Z', '2026-12-12T02:00:00Z');
  `);
  const pend = (await getStation({ DB: db as never }, 'MAN-PEND000001'))!;
  const kept = (await getStation({ DB: db as never }, 'MAN-KEPT000002'))!;
  assert.equal(stationBody(pend).manual, 'pending');
  assert.equal(stationBody(pend).reference, 'REF-1');
  assert.equal(stationBody(kept).manual, 'reviewed');
  assert.equal(searchBody(pend.station).manual, 'pending');
  assert.equal(searchBody(kept.station).manual, 'reviewed');
  // The sitemap has every station with a page, so not the rejected one.
  const listed = (await listStations({ DB: db as never })).map((s) => s.id);
  assert.deepEqual(listed, ['MAN-KEPT000002', 'MAN-PEND000001']);
  // Comments endpoint returns 404 for rejected manual stations.
  const commentsRes = await worker.fetch(new Request(`${SITE}/api/v1/stations/MAN-REJ0000003/comments`), { DB: db } as never, {} as never);
  assert.equal(commentsRes.status, 404);
  // The search results and the home page's recent list do not set them apart.
  assert.doesNotMatch(searchPage('pt', 'Pendente', [pend.station], 20), /manualmente|chip/i);
  assert.doesNotMatch(homePage('pt', [{
    id: 'MAN-KEPT000002', name: 'Mantido', municipality: null, source: 'manual', status: 'active',
    photos: [{ id: 'p1', credit: 'Ana', panoramax_id: 'pano-1' }],
  }]), /Adicionado manualmente/);
});

test('a NAP station is not re-keyed into an unreviewed manual one', async () => {
  const db = d1();
  await seed(db);
  db.sql.exec(`
    INSERT INTO stations (id, code, name, lat, lon, source, status, updated_at) VALUES
      ('EZC-AMD-00051', 'AMD-00051', 'Fora', 38.7, -9.1, 'nap', 'missing_from_nap', 'x');
    INSERT INTO stations (id, name, lat, lon, source, status, added_by, added_at, updated_at) VALUES
      ('MAN-AAAAAAAAAA', 'Manual', 38.7, -9.1, 'manual', 'active', 'ana', '2026-12-12T01:00:00Z', 'x');
  `);
  const res = await rekey(post('/admin/rekey', { old: 'EZC-AMD-00051', new: 'MAN-AAAAAAAAAA', lang: 'pt' }),
    { DB: db, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 'c' } as never, new Date('2026-12-12T12:00:00Z'),
    async () => new Response('{}'));
  assert.match(res.headers.get('location')!, /erro=missing/);
  assert.equal(db.sql.prepare('SELECT COUNT(*) AS n FROM station_aliases').get()!.n, 0);
});

test('a kept manual station is out of the merge queue: a stale merge form is refused', async () => {
  const db = d1();
  await seed(db);
  db.sql.exec(`
    INSERT INTO stations (id, name, lat, lon, source, status, added_by, added_at, reviewed_at, updated_at) VALUES
      ('MAN-AAAAAAAAAA', 'Manual', 38.7, -9.1, 'manual', 'active', 'ana', '2026-12-12T01:00:00Z', '2026-12-12T02:00:00Z', 'x');
    INSERT INTO stations (id, code, name, lat, lon, source, status, updated_at) VALUES
      ('EZC-AMD-00051', 'AMD-00051', 'NAP', 38.7, -9.1, 'nap', 'active', 'x');
  `);
  const res = await rekey(post('/admin/rekey', { old: 'MAN-AAAAAAAAAA', new: 'EZC-AMD-00051', lang: 'pt', back: 'manual' }),
    { DB: db, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 'c' } as never, new Date('2026-12-12T12:00:00Z'),
    async () => new Response('{}'));
  assert.match(res.headers.get('location')!, /erro=stale/);
  assert.equal(db.sql.prepare('SELECT COUNT(*) AS n FROM station_aliases').get()!.n, 0);
});

test('a kept manual station that turns up in the NAP is suggested, and merges with everything it has', async () => {
  const db = d1();
  await seed(db);
  db.sql.exec(`
    INSERT INTO stations (id, name, codes, lat, lon, source, status, added_by, added_at, reviewed_at, updated_at) VALUES
      ('MAN-AAAAAAAAAA', 'Manual', 'AMD-00051', 38.7, -9.1, 'manual', 'active', 'ana', '2026-12-12T01:00:00Z', '2026-12-12T02:00:00Z', 'x'),
      ('MAN-BBBBBBBBBB', 'Sem par', NULL, 40.7, -8.1, 'manual', 'active', 'ana', '2026-12-12T01:00:00Z', '2026-12-12T02:00:00Z', 'x');
    INSERT INTO stations (id, code, name, lat, lon, source, status, updated_at) VALUES
      ('EZC-AMD-00051', 'AMD-00051', 'NAP', 38.7, -9.1, 'nap', 'active', 'x');
    INSERT INTO photos (id, station_id, uploader_id, credit, status, approved_at, created_at) VALUES
      ('55555555-5555-5555-5555-555555555555', 'MAN-AAAAAAAAAA', 'ana', 'Ana', 'published', 'x', 'x'),
      ('66666666-6666-6666-6666-666666666666', 'MAN-BBBBBBBBBB', 'ana', 'Ana', 'published', 'x', 'x');
    INSERT INTO comments (id, station_id, user_id, body, status, created_at) VALUES ('c1', 'MAN-AAAAAAAAAA', 'ana', 'olá', 'published', 'x');
    INSERT INTO station_ratings (station_id, user_id, stars, updated_at) VALUES ('MAN-AAAAAAAAAA', 'ana', 5, 'x');
  `);
  assert.deepEqual((await missingStationsWithPhotos({ DB: db } as never)).map((r) => [r.id, r.suggest]), [['MAN-AAAAAAAAAA', 'EZC-AMD-00051']]);
  const res = await rekey(post('/admin/rekey', { old: 'MAN-AAAAAAAAAA', new: 'EZC-AMD-00051', lang: 'pt' }),
    { DB: db, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 'c' } as never, new Date('2026-12-12T12:00:00Z'), async () => new Response('{}'));
  assert.match(res.headers.get('location')!, /ok=merged/);
  for (const table of ['photos', 'comments', 'station_ratings']) {
    assert.equal(db.sql.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE station_id = 'EZC-AMD-00051'`).get()!.n, 1, table);
  }
  assert.equal(db.sql.prepare(`SELECT status FROM stations WHERE id = 'MAN-AAAAAAAAAA'`).get()!.status, 'merged');
});

test('a manual station never merges into another manual one', async () => {
  const db = d1();
  await seed(db);
  db.sql.exec(`
    INSERT INTO stations (id, name, lat, lon, source, status, added_by, added_at, updated_at) VALUES
      ('MAN-AAAAAAAAAA', 'Um', 38.7, -9.1, 'manual', 'active', 'ana', '2026-12-12T01:00:00Z', 'x'),
      ('MAN-BBBBBBBBBB', 'Outro', 38.7, -9.1, 'manual', 'active', 'ana', '2026-12-12T01:00:00Z', 'x');
  `);
  const res = await rekey(post('/admin/rekey', { old: 'MAN-AAAAAAAAAA', new: 'MAN-BBBBBBBBBB', lang: 'pt', back: 'manual' }),
    { DB: db, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 'c' } as never, new Date('2026-12-12T12:00:00Z'),
    async () => new Response('{}'));
  assert.match(res.headers.get('location')!, /erro=missing/);
  assert.equal(db.sql.prepare('SELECT COUNT(*) AS n FROM station_aliases').get()!.n, 0);
});
