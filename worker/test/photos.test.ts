import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DAILY_LIMIT, checkImage, parseMeta, sameShape, submitPhoto, sweepIncoming, sweepLarge, sweepStaging, uploadLarge, uploadsOpen, type PhotoEnv } from '../src/photos.ts';
import { tokenHash } from '../src/auth.ts';
import { relocatePhotos } from '../src/relocate.ts';
import { d1 } from './d1.ts';
import { callList, fakePanoramax, type FakePanoramax } from './pano.ts';

// A minimal clean JPEG of a given size: SOI, JFIF, DQT, SOF0, scan, EOI.
function jpeg(width: number, height: number, extra: number[] = []): Uint8Array {
  const seg = (m: number, p: number[]) => [0xff, m, (p.length + 2) >> 8, (p.length + 2) & 0xff, ...p];
  return Uint8Array.from([
    0xff, 0xd8,
    ...seg(0xe0, [74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...extra,
    ...seg(0xdb, new Array(65).fill(1)),
    ...seg(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]),
    0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, 0x34, 0xff, 0xd9,
  ]);
}
const EXIF = [0xff, 0xe1, 0, 8, 69, 120, 105, 102, 0, 0];

const NOW = new Date('2026-11-25T10:00:00Z');
const goodMeta = {
  station: 'EZC-AMD-00051', target: 'PTEZCEAMD000511', taken_at: '2026-11-20T10:15:00+00:00',
  exif_lat: 38.788, exif_lon: -9.2266, license: true, no_people: true,
};

test('parseMeta: accepts a full upload and one without GPS or date', () => {
  assert.deepEqual(parseMeta(JSON.stringify(goodMeta), NOW), {
    station: 'EZC-AMD-00051', target: 'PTEZCEAMD000511', kind: 'photo', location: null, part: null,
    taken_at: '2026-11-20T10:15:00+00:00', exif_lat: 38.788, exif_lon: -9.2266,
  });
  const bare = parseMeta(JSON.stringify({ ...goodMeta, taken_at: null, exif_lat: null, exif_lon: null }), NOW);
  assert.deepEqual(bare, { station: 'EZC-AMD-00051', target: 'PTEZCEAMD000511', kind: 'photo', location: null, part: null, taken_at: null, exif_lat: null, exif_lon: null });
  // «Local»: a location id and a part, the target is the station itself.
  const local = { ...goodMeta, target: 'EZC-AMD-00051', location: 'HUB-w42', part: 'entrance' };
  assert.deepEqual(parseMeta(JSON.stringify(local), NOW), {
    station: 'EZC-AMD-00051', target: 'EZC-AMD-00051', kind: 'photo', location: 'HUB-w42', part: 'entrance',
    taken_at: '2026-11-20T10:15:00+00:00', exif_lat: 38.788, exif_lon: -9.2266,
  });
  assert.equal(parseMeta(JSON.stringify({ ...local, part: 'roof' }), NOW), 'bad_meta');
  assert.equal(parseMeta(JSON.stringify({ ...local, location: 'X-1' }), NOW), 'bad_target');
  assert.equal(parseMeta(JSON.stringify({ ...local, target: 'PTEZCEAMD000511' }), NOW), 'bad_target');
  assert.equal(parseMeta(JSON.stringify({ ...local, kind: 'plate' }), NOW), 'bad_target');
  assert.equal(parseMeta(JSON.stringify({ ...goodMeta, part: 'overview' }), NOW), 'bad_meta');
});

test('parseMeta: consents, targets, dates and coordinates are checked', () => {
  const p = (over: Record<string, unknown>) => parseMeta(JSON.stringify({ ...goodMeta, ...over }), NOW);
  assert.equal(p({ license: false }), 'consent_required');
  assert.equal(p({ no_people: 'yes' }), 'consent_required');
  assert.equal(p({ station: '../x' }), 'bad_target');
  assert.equal(p({ target: 'a b' }), 'bad_target');
  assert.equal(p({ taken_at: '2026-11-20 10:15:00' }), 'bad_meta');
  assert.equal(p({ taken_at: '2027-01-01T00:00:00Z' }), 'bad_meta');   // the future
  assert.equal(p({ taken_at: '1999-12-31T23:59:59Z' }), 'bad_meta');
  assert.equal(p({ exif_lat: 91 }), 'bad_meta');
  assert.equal(p({ exif_lon: null }), 'bad_meta');                      // half a position
  assert.equal(p({ exif_lat: '38.7' }), 'bad_meta');
  assert.equal(parseMeta('{', NOW), 'bad_meta');
  assert.equal(parseMeta(null, NOW), 'bad_meta');
  assert.equal(parseMeta('x'.repeat(3000), NOW), 'bad_meta');
});

test('parseMeta: a rating plate goes on the station, never on a socket', () => {
  const p = (over: Record<string, unknown>) => parseMeta(JSON.stringify({ ...goodMeta, ...over }), NOW);
  assert.equal((p({ kind: 'plate', target: 'EZC-AMD-00051' }) as { kind: string }).kind, 'plate');
  assert.equal(p({ kind: 'plate' }), 'bad_target');
  assert.equal(p({ kind: 'sticker' }), 'bad_meta');
});

test('checkImage: clean JPEG within its size, nothing else', () => {
  assert.deepEqual(checkImage(jpeg(2048, 1536), 'full'), { width: 2048, height: 1536 });
  assert.deepEqual(checkImage(jpeg(300, 400), 'thumb'), { width: 300, height: 400 });
  assert.equal(checkImage(jpeg(2049, 1536), 'full'), null);
  assert.equal(checkImage(jpeg(1025, 700), 'main'), null);
  assert.equal(checkImage(jpeg(50, 40), 'full'), null);
  assert.equal(checkImage(jpeg(2048, 1536, EXIF), 'full'), null);
  assert.equal(checkImage(new Uint8Array([1, 2, 3]), 'thumb'), null);
});

test('sameShape: the three sizes must be one picture', () => {
  assert.ok(sameShape({ width: 2048, height: 1536 }, { width: 400, height: 300 }));
  assert.ok(sameShape({ width: 1536, height: 2048 }, { width: 300, height: 400 }));
  assert.ok(sameShape({ width: 2048, height: 1365 }, { width: 400, height: 267 }));
  assert.ok(!sameShape({ width: 2048, height: 1536 }, { width: 400, height: 400 }));
});

// --- submitPhoto, on the real SQL, with fake R2 and Panoramax ---

interface Fakes {
  env: PhotoEnv;
  db: ReturnType<typeof d1>;
  // The photos this test sent (not the ones seeded for the daily limit).
  rows: () => Map<string, Record<string, unknown>>;
  r2: Map<string, Uint8Array>;
  pano: FakePanoramax;
  waits: Promise<unknown>[];
  licenseSet: () => boolean;
  // What siteverify answers, and what it was asked.
  turnstile: Record<string, unknown>;
  verified: { response: unknown; remoteip: unknown; secret: unknown }[];
}

async function fakes(opts: { readOnly?: boolean; count?: number; role?: string; socket?: boolean; turnstile?: Record<string, unknown> } = {}): Promise<Fakes> {
  const db = d1();
  db.sql.exec(`
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('u1', 1, 'Ana', '${opts.role ?? 'contributor'}', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('${await tokenHash('abc')}', 'u1', 'x', '2999-01-01');
    INSERT INTO api_tokens (id, user_id, token_hash, prefix, name, scopes, created_at, expires_at)
      VALUES ('t1', 'u1', '${await tokenHash('oop_abc')}', 'oop_abc', 't', 'photos:write', 'x', '2999-01-01');
    INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, updated_at)
      VALUES ('EZC-AMD-00051', 'AMD-00051', 'EZC3', 'EZ', 'Posto', 38.78791, -9.226767, 'active', 'x');
    ${opts.socket === false ? '' : `INSERT INTO evses (station_id, point_id, evse_id, evse_compact, dc, updated_at)
      VALUES ('EZC-AMD-00051', 'AMD-1', 'PT*EZC*E*AMD*00051*1', 'PTEZCEAMD000511', 0, 'x');`}`);
  for (let i = 0; i < (opts.count ?? 0); i++) {
    db.sql.exec(`INSERT INTO photos (id, station_id, uploader_id, status, created_at) VALUES ('seed-${i}', 'EZC-AMD-00051', 'u1', 'pending', '${NOW.toISOString()}')`);
  }
  const r2 = new Map<string, Uint8Array>();
  const r2meta = new Map<string, Record<string, string>>();
  const pano = fakePanoramax();
  const f: Fakes = {
    env: {} as PhotoEnv, db, r2, pano, waits: [], verified: [],
    turnstile: opts.turnstile ?? { success: true, hostname: 'olhaoposto.ocarroeletrico.com', action: 'upload' },
    rows: () => new Map((db.sql.prepare(`SELECT * FROM photos WHERE id NOT LIKE 'seed-%'`).all() as Record<string, unknown>[]).map((r) => [r.id as string, { ...r }])),
    licenseSet: () => (db.sql.prepare(`SELECT license_accepted_at AS a FROM users WHERE id = 'u1'`).get() as { a: string | null }).a !== null,
  };
  pano.other = (url, init) => {
    if (url !== 'https://challenges.cloudflare.com/turnstile/v0/siteverify') return null;
    const b = init?.body as FormData;
    f.verified.push({ response: b.get('response'), remoteip: b.get('remoteip'), secret: b.get('secret') });
    return new Response(JSON.stringify(f.turnstile));
  };
  // D1 refusing writes (its daily limit): reads go through.
  const DB = opts.readOnly
    ? {
      ...db,
      prepare(sql: string) {
        const s = db.prepare(sql);
        return Object.assign(s, { async run() { throw new Error('D1_ERROR: writes are blocked'); } });
      },
      async batch() { throw new Error('D1_ERROR: writes are blocked'); },
    }
    : db;
  f.env = {
    DB,
    OSM_CLIENT_ID: 'id', OSM_CLIENT_SECRET: 'secret', PANORAMAX_TOKEN: 'token', PANORAMAX_URL: 'https://pano.test',
    TURNSTILE_SITEKEY: 'site-key', TURNSTILE_SECRET: 'ts-secret',
    PICTURES: { async head() { return null; }, async put() {}, async delete() {} },
    STAGING: {
      async get(k: string) { const b = r2.get(k); return b ? { arrayBuffer: async () => b.buffer } : null; },
      async put(k: string, v: Uint8Array, o?: { customMetadata?: Record<string, string> }) { r2.set(k, v); r2meta.set(k, o?.customMetadata ?? {}); },
      async delete(keys: string | string[]) { for (const k of [keys].flat()) { r2.delete(k); r2meta.delete(k); } },
      async head(k: string) { return r2.has(k) ? { customMetadata: r2meta.get(k) } : null; },
      async list({ prefix }: { prefix: string }) { return { objects: [...r2.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key, uploaded: NOW })), truncated: false }; },
    },
  } as unknown as PhotoEnv;
  return f;
}
// Panoramax calls only (not Turnstile).
const panoCalls = (f: Fakes) => callList(f.pano);

function upload(opts: { meta?: Record<string, unknown>; origin?: string; full?: Uint8Array; turnstile?: string | null; token?: string } = {}) {
  const body = new FormData();
  body.append('full', new Blob([opts.full ?? jpeg(2048, 1536)], { type: 'image/jpeg' }), 'full.jpg');
  body.append('main', new Blob([jpeg(1024, 768)], { type: 'image/jpeg' }), 'main.jpg');
  body.append('thumb', new Blob([jpeg(400, 300)], { type: 'image/jpeg' }), 'thumb.jpg');
  body.append('meta', JSON.stringify(opts.meta ?? goodMeta));
  if (opts.turnstile !== null) body.append('turnstile', opts.turnstile ?? 'ts-token');
  return new Request('https://olhaoposto.ocarroeletrico.com/api/v1/photos', {
    method: 'POST', body,
    headers: opts.token
      ? { authorization: `Bearer ${opts.token}`, 'cf-connecting-ip': '192.0.2.1' }
      : { origin: opts.origin ?? 'https://olhaoposto.ocarroeletrico.com', cookie: '__Host-oop_session=abc', 'cf-connecting-ip': '192.0.2.1' },
  });
}

const run = async (f: Fakes, req: Request) => {
  const res = await submitPhoto(req, f.env, { waitUntil: (p) => f.waits.push(p) }, f.pano.fetch, NOW);
  await Promise.all(f.waits);
  return { status: res.status, body: await res.json() as Record<string, unknown> };
};

test('submitPhoto: closed until sign-in, the token and the bucket all exist', async () => {
  const f = await fakes();
  assert.equal(uploadsOpen(f.env), true);
  for (const key of ['PANORAMAX_TOKEN', 'STAGING', 'OSM_CLIENT_SECRET', 'TURNSTILE_SITEKEY', 'TURNSTILE_SECRET'] as const) {
    const g = await fakes();
    delete (g.env as unknown as Record<string, unknown>)[key];
    assert.deepEqual(await run(g, upload()), { status: 503, body: { error: 'uploads_closed' } });
  }
});

test('submitPhoto: a good upload waits in staging and D1, and Panoramax gets nothing yet', async () => {
  const f = await fakes();
  const { status, body } = await run(f, upload());
  assert.equal(status, 201);
  assert.equal(body.status, 'pending');
  const row = f.rows().get(body.id as string)!;
  assert.equal(row.status, 'pending');
  assert.equal(row.panoramax_set, null);
  assert.equal(row.panoramax_id, null);
  assert.equal(row.evse_compact, 'PTEZCEAMD000511');
  assert.equal(row.credit, 'Ana');
  assert.match(row.full_sha256 as string, /^[0-9a-f]{64}$/);
  assert.ok((row.distance_m as number) < 30);
  assert.deepEqual([...f.r2.keys()].sort(), [`${body.id}/full.jpg`, `${body.id}/main.jpg`, `${body.id}/thumb.jpg`]);
  assert.deepEqual(panoCalls(f), []);
  assert.ok(f.licenseSet());
});

test('submitPhoto: a station merged before the row is written takes no photo', async () => {
  const f = await fakes();
  const prepare = f.env.DB.prepare.bind(f.env.DB);
  // The merge commits after the station was read, before the INSERT.
  f.env.DB.prepare = (sql: string) => {
    if (sql.includes('INSERT INTO photos')) f.db.sql.exec(`UPDATE stations SET status = 'merged'`);
    return prepare(sql);
  };
  const { status, body } = await run(f, upload());
  assert.deepEqual({ status, body }, { status: 400, body: { error: 'bad_target' } });
  assert.equal(f.rows().size, 0);
  assert.equal(f.r2.size, 0);
});

test('submitPhoto: a station rejected while the files are written leaves no pending photo', async () => {
  const f = await fakes();
  const prepare = f.env.DB.prepare.bind(f.env.DB);
  // The rejection commits between the row and its final update.
  f.env.DB.prepare = (sql: string) => {
    if (sql.includes(`UPDATE photos SET status = 'pending'`)) f.db.sql.exec(`UPDATE stations SET status = 'rejected'`);
    return prepare(sql);
  };
  const { status, body } = await run(f, upload());
  assert.deepEqual({ status, body }, { status: 400, body: { error: 'bad_target' } });
  // The row is left failed for the sweep, and nothing in staging.
  assert.equal([...f.rows().values()][0].status, 'failed');
  assert.equal(f.r2.size, 0);
});

test('submitPhoto: the same file twice is refused at once', async () => {
  const f = await fakes();
  assert.equal((await run(f, upload())).status, 201);
  assert.deepEqual(await run(f, upload()), { status: 409, body: { error: 'duplicate' } });
  assert.equal(f.rows().size, 1);
  // Once that photo is refused or removed, the file can come again.
  f.db.sql.exec(`UPDATE photos SET status = 'removed'`);
  assert.equal((await run(f, upload())).status, 201);
  // Two at the same moment: both pass the check, the unique index stops the
  // second.
  f.db.sql.exec(`UPDATE photos SET status = 'removed'`);
  const db = f.db as unknown as { prepare: (sql: string) => unknown };
  const prepare = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    if (sql.includes('SELECT 1 AS x FROM photos WHERE full_sha256')) return { bind: () => ({ first: async () => null }) };
    return prepare(sql);
  };
  assert.equal((await run(f, upload())).status, 201);
  assert.deepEqual(await run(f, upload()), { status: 409, body: { error: 'duplicate' } });
});

test('submitPhoto: moderators and admins publish at once, into the gallery, even without GPS; trusted unless the GPS is far', async () => {
  const noGps = { ...goodMeta, exif_lat: null, exif_lon: null };
  for (const role of ['moderator', 'admin']) {
    const f = await fakes({ role });
    const { status, body } = await run(f, upload({ meta: noGps }));
    assert.equal(status, 201, role);
    assert.equal(body.status, 'published', role);
    const row = f.rows().get(body.id as string)!;
    assert.equal(row.status, 'published', role);
    assert.equal(row.approved_by, 'u1', role);
    assert.deepEqual(panoCalls(f), ['POST /api/upload_sets', 'POST /api/upload_sets/set-1/files', 'POST /api/upload_sets/set-1/complete'], role);
    assert.equal(row.panoramax_set, 'set-1', role);
    assert.equal(row.panoramax_id, 'pic-2', role);
  }
  const far = { ...goodMeta, exif_lat: goodMeta.exif_lat + 0.01 }; // about 1.1 km
  for (const [role, meta, want] of [
    ['trusted', goodMeta, 'published'], ['trusted', noGps, 'published'], ['trusted', far, 'pending'],
    ['contributor', goodMeta, 'pending'], ['contributor', noGps, 'pending'],
  ] as const) {
    const { body } = await run(await fakes({ role }), upload({ meta }));
    assert.equal(body.status, want, `${role} ${meta.exif_lat}`);
  }
});

test('submitPhoto: a trusted photo without GPS waits for a moderator where the station is not active', async () => {
  const noGps = { ...goodMeta, exif_lat: null, exif_lon: null };
  for (const status of ['missing_from_nap', 'missing_from_osm']) {
    const f = await fakes({ role: 'trusted' });
    f.db.sql.exec(`UPDATE stations SET status = '${status}'`);
    assert.deepEqual((await run(f, upload({ meta: noGps }))).body.status, 'pending', status);
    assert.equal(f.pano.pictures.size, 0, status);
  }
});

test('submitPhoto: a direct publish that fails leaves the photo pending, and says why in the logs', async (t) => {
  const warned = t.mock.method(console, 'warn', () => {});
  const said = () => warned.mock.calls.map((c) => String(c.arguments[0])).filter((m) => m.startsWith('upload: direct publish'));
  // Panoramax says no.
  const f = await fakes({ role: 'trusted' });
  f.pano.fail = (_m, path) => (path.endsWith('/files') ? 503 : null);
  const { status, body } = await run(f, upload());
  assert.deepEqual([status, body.status], [201, 'pending']);
  assert.deepEqual(said(), [`upload: direct publish ${body.id} left pending: panoramax`]);
  // D1 stops halfway: an error, not an answer.
  warned.mock.resetCalls();
  const g = await fakes({ role: 'trusted' });
  const DB = g.env.DB as unknown as { prepare(sql: string): unknown };
  const { prepare } = DB;
  let sent = false;
  DB.prepare = (sql) => { if (sent) throw new Error('D1 down'); return prepare.call(DB, sql); };
  const fetcher = g.pano.fetch;
  g.pano.fetch = async (url, init) => { const r = await fetcher(url, init); if (url.endsWith('/complete')) sent = true; return r; };
  const second = await run(g, upload());
  assert.equal(second.body.status, 'pending');
  assert.equal(said().length, 1);
  assert.match(said()[0], /^upload: direct publish .* failed:/);
});

test('submitPhoto: a direct publish stays pending when Panoramax refuses', async () => {
  const f = await fakes({ role: 'admin' });
  f.pano.fail = () => 500;
  const { status, body } = await run(f, upload());
  assert.equal(status, 201);
  assert.equal(body.status, 'pending');
  assert.equal(f.rows().get(body.id as string)!.status, 'pending');
  assert.equal(f.r2.size, 3);
});

test('submitPhoto: a photo of the station in general has no socket', async () => {
  const f = await fakes();
  const { status, body } = await run(f, upload({ meta: { ...goodMeta, target: 'EZC-AMD-00051' } }));
  assert.equal(status, 201);
  assert.equal(f.rows().get(body.id as string)!.evse_compact, null);
});

test('submitPhoto: refuses other sites, bad photos, unknown targets and the daily limit', async () => {
  assert.equal((await run(await fakes(), upload({ origin: 'https://evil.example' }))).status, 403);
  assert.deepEqual((await run(await fakes(), upload({ full: jpeg(2048, 1536, EXIF) }))).body, { error: 'bad_photo' });
  assert.deepEqual((await run(await fakes(), upload({ full: jpeg(1536, 2048) }))).body, { error: 'bad_photo' });
  assert.deepEqual((await run(await fakes(), upload({ meta: { ...goodMeta, station: 'NOPE-1' } }))).body, { error: 'bad_target' });
  assert.deepEqual((await run(await fakes({ socket: false }), upload())).body, { error: 'bad_target' });
  assert.deepEqual((await run(await fakes({ count: 50 }), upload())).body, { error: 'daily_limit' });
  assert.equal((await run(await fakes({ count: 50, role: 'trusted' }), upload())).status, 201);
  // None of these reached Panoramax or wrote a row.
  const f = await fakes({ count: 50 });
  await run(f, upload());
  assert.deepEqual(panoCalls(f), []);
  assert.equal(f.rows().size, 0);
});

test('submitPhoto: too many uploads in a minute from one account', async () => {
  const f = await fakes();
  const keys: string[] = [];
  (f.env as unknown as Record<string, unknown>).UPLOAD_LIMIT = { async limit({ key }: { key: string }) { keys.push(key); return { success: false }; } };
  assert.deepEqual(await run(f, upload()), { status: 429, body: { error: 'too_fast' } });
  assert.deepEqual(keys, ['u1']);
  assert.equal(f.verified.length, 0);
  assert.equal(f.rows().size, 0);
});

test('submitPhoto: per-IP UPLOAD_LIMIT blocks bursts even across accounts', async () => {
  const f = await fakes();
  const keys: string[] = [];
  (f.env as unknown as Record<string, unknown>).UPLOAD_LIMIT = {
    async limit({ key }: { key: string }) { keys.push(key); return { success: !key.startsWith('ip:') }; },
  };
  assert.deepEqual(await run(f, upload()), { status: 429, body: { error: 'too_fast' } });
  assert.deepEqual(keys, ['u1', 'ip:192.0.2.1']);
  assert.equal(f.verified.length, 0);
  assert.equal(f.rows().size, 0);
});

test('submitPhoto: Turnstile is checked before anything is written', async () => {
  const f = await fakes();
  await run(f, upload());
  assert.deepEqual(f.verified, [{ response: 'ts-token', remoteip: '192.0.2.1', secret: 'ts-secret' }]);
  const cases: [Record<string, unknown> | undefined, string | null | undefined][] = [
    [undefined, null],                                                                       // no token
    [undefined, ''],
    [{ success: false, 'error-codes': ['invalid-input-response'] }, undefined],
    [{ success: true, hostname: 'evil.example', action: 'upload' }, undefined],              // token for another site
    [{ success: true, hostname: 'olhaoposto.ocarroeletrico.com', action: 'login' }, undefined],
  ];
  for (const [answer, token] of cases) {
    const g = await fakes(answer ? { turnstile: answer } : {});
    assert.deepEqual(await run(g, upload({ turnstile: token })), { status: 403, body: { error: 'turnstile' } });
    assert.deepEqual(panoCalls(g), []);
    assert.equal(g.rows().size, 0);
  }
});

test('submitPhoto: D1 refusing writes answers 503 before anything is sent', async () => {
  const f = await fakes({ readOnly: true });
  const { status, body } = await run(f, upload());
  assert.equal(status, 503);
  assert.deepEqual(body, { error: 'unavailable' });
  assert.equal(f.r2.size, 0);
  assert.equal(f.rows().size, 0);
  assert.deepEqual(panoCalls(f), []);
});

test('submitPhoto: a storage failure leaves only a failed row', async () => {
  const f = await fakes();
  (f.env.STAGING as unknown as { put: unknown }).put = async () => { throw new Error('R2 down'); };
  const { status, body } = await run(f, upload());
  assert.equal(status, 502);
  assert.deepEqual(body, { error: 'upload_failed' });
  assert.equal(f.r2.size, 0);
  assert.deepEqual([...f.rows().values()].map((r) => r.status), ['failed']);
  assert.ok(!f.licenseSet());
});

test('submitPhoto: an API token uploads without Turnstile or an origin, with the same checks', async () => {
  const f = await fakes();
  const { status, body } = await run(f, upload({ token: 'oop_abc', turnstile: null }));
  assert.equal(status, 201);
  assert.equal(f.verified.length, 0);
  assert.equal(f.rows().get(body.id as string)!.status, 'pending');
  assert.deepEqual((await run(await fakes(), upload({ token: 'oop_abc', turnstile: null, full: jpeg(2048, 1536, EXIF) }))).body, { error: 'bad_photo' });
  assert.deepEqual((await run(await fakes(), upload({ token: 'not-ours', turnstile: null }))).body, { error: 'sign_in_required' });
});

test('submitPhoto: a location photo is taken at a station inside it, the hub or its station area', async () => {
  const send = async (location: string) => {
    const f = await fakes();
    f.db.sql.exec(`
      INSERT INTO locations (id, level, lat, lon, stalls, status, updated_at) VALUES ('HUB-w100', 'hub', 38.78, -9.22, 0, 'active', 'x');
      INSERT INTO locations (id, level, hub_id, lat, lon, stalls, status, updated_at) VALUES
        ('EST-w200', 'estacao', 'HUB-w100', 38.78, -9.22, 0, 'active', 'x'),
        ('EST-w300', 'estacao', 'HUB-w100', 38.78, -9.22, 0, 'active', 'x');
      UPDATE stations SET location_id = 'HUB-w100', area_id = 'EST-w200' WHERE id = 'EZC-AMD-00051';`);
    const res = await run(f, upload({ meta: { ...goodMeta, target: 'EZC-AMD-00051', location, part: 'entrance' } }));
    return { ...res, row: f.rows().get(res.body.id as string) };
  };
  for (const id of ['HUB-w100', 'EST-w200']) {
    const ok = await send(id);
    assert.equal(ok.status, 201, id);
    assert.equal(ok.row!.location_id, id);
  }
  // Another area of the same hub, an unknown id and a malformed one.
  for (const id of ['EST-w300', 'HUB-w999', 'HUB-x1']) {
    assert.deepEqual((await send(id)).body, { error: 'bad_target' }, id);
  }
});

test('sweepStaging: deletes the files of dead uploads, never of pending ones', async () => {
  const db = d1();
  const now = new Date('2026-12-10T12:00:00Z');
  const at = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();
  db.sql.exec(`
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('u1', 1, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, updated_at)
      VALUES ('EZC-AMD-00051', 'AMD-00051', 'EZC3', 'EZ', 'Posto', 38.78791, -9.226767, 'active', 'x');
    INSERT INTO photos (id, station_id, uploader_id, status, created_at) VALUES
      ('dead', 'EZC-AMD-00051', 'u1', 'uploading', '${at(2)}'),
      ('fail', 'EZC-AMD-00051', 'u1', 'failed', '${at(5)}'),
      ('live', 'EZC-AMD-00051', 'u1', 'uploading', '${at(0.1)}'),
      ('wait', 'EZC-AMD-00051', 'u1', 'pending', '${at(10)}'),
      ('old', 'EZC-AMD-00051', 'u1', 'failed', '${at(24 * 4)}');`);
  const deleted: string[] = [];
  const env = { DB: db, STAGING: { put: async () => {}, delete: async (k: string | string[]) => { deleted.push(...[k].flat()); } } };
  assert.equal(await sweepStaging(env as never, now), 2);
  assert.deepEqual([...deleted].sort(), ['dead', 'fail'].flatMap((id) => [`${id}/full.jpg`, `${id}/main.jpg`, `${id}/thumb.jpg`, `large/${id}.jpg`]).sort());
  const status = (id: string) => (db.sql.prepare('SELECT status FROM photos WHERE id = ?').get(id) as { status: string }).status;
  assert.equal(status('dead'), 'failed');
  assert.equal(status('live'), 'uploading');
  assert.equal(status('wait'), 'pending');
  assert.equal(await sweepStaging({ DB: db } as never, now), 0);
});

test('sweepStaging: a cursor walks past cleaned rows; a failed delete is tried again', async () => {
  const db = d1();
  const now = new Date('2026-12-10T12:00:00Z');
  const at = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();
  const rows = Array.from({ length: 25 }, (_, i) =>
    `('f${String(i).padStart(2, '0')}', 'EZC-AMD-00051', 'u1', 'failed', '${at(30 - (i < 21 ? 0 : i))}')`);
  db.sql.exec(`
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('u1', 1, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, updated_at)
      VALUES ('EZC-AMD-00051', 'AMD-00051', 'EZC3', 'EZ', 'Posto', 38.78791, -9.226767, 'active', 'x');
    INSERT INTO photos (id, station_id, uploader_id, status, created_at) VALUES ${rows.join(', ')},
      ('late', 'EZC-AMD-00051', 'u1', 'uploading', '${at(2)}');`);
  const seen: string[] = [];
  let down = false;
  const env = { DB: db, STAGING: { delete: async (k: string[]) => {
    if (down) throw new Error('r2 down');
    seen.push(...new Set(k.map((x) => x.replace(/^large\//, '').replace(/[/.].*/, ''))));
  } } };
  // 21 rows share one created_at: the id breaks the tie across batches.
  assert.equal(await sweepStaging(env as never, now), 20);
  down = true;
  await assert.rejects(sweepStaging(env as never, now));
  down = false;
  assert.equal(await sweepStaging(env as never, now), 6);
  assert.equal(await sweepStaging(env as never, now), 0);
  assert.equal(new Set(seen).size, 26);
  assert.equal(seen.length, 26);   // each row once
  assert.ok(seen.includes('late'));
});

test('parseMeta: new_station creates a manual station atomically and rejects conflicts or bad coords', () => {
  const base = {
    new_station: { name: '  Posto   Novo ', ref: 'AMD-00051', lat: 38.7, lon: -9.1 },
    kind: 'photo', license: true, no_people: true,
    taken_at: null, exif_lat: null, exif_lon: null,
  };
  assert.deepEqual(parseMeta(JSON.stringify(base), NOW), {
    station: '', target: '', kind: 'photo', location: null, part: null,
    taken_at: null, exif_lat: null, exif_lon: null,
    new_station: { name: 'Posto Novo', ref: 'AMD-00051', lat: 38.7, lon: -9.1 },
  });
  assert.deepEqual(parseMeta(JSON.stringify({ ...base, kind: 'plate', new_station: { name: 'P', lat: 38.7, lon: -9.1 } }), NOW), {
    station: '', target: '', kind: 'plate', location: null, part: null,
    taken_at: null, exif_lat: null, exif_lon: null,
    new_station: { name: 'P', ref: null, lat: 38.7, lon: -9.1 },
  });
  assert.equal(parseMeta(JSON.stringify({ ...base, station: 'EZC-AMD-00051' }), NOW), 'bad_target');
  assert.equal(parseMeta(JSON.stringify({ ...base, target: 'EZC-AMD-00051' }), NOW), 'bad_target');
  assert.equal(parseMeta(JSON.stringify({ ...base, location: 'HUB-w1', part: 'overview' }), NOW), 'bad_target');
  assert.equal(parseMeta(JSON.stringify({ ...base, new_station: { name: '', lat: 38.7, lon: -9.1 } }), NOW), 'bad_station');
  assert.equal(parseMeta(JSON.stringify({ ...base, new_station: { name: 'Paris', lat: 48.8, lon: 2.3 } }), NOW), 'station_outside');
});

test('submitPhoto with new_station: creates manual station + photo atomically, bumps manual_changed, and publishes for trusted as on any station', async () => {
  const f = await fakes({ role: 'trusted' });
  const ctx = { waitUntil: (p: Promise<unknown>) => { f.waits.push(p); } };
  const newMeta = {
    new_station: { name: 'Posto Novo', ref: 'AMD-99999', lat: 38.7, lon: -9.1 },
    kind: 'photo', license: true, no_people: true,
    taken_at: '2026-11-20T10:15:00+00:00', exif_lat: 38.7, exif_lon: -9.1,
  };
  const res = await submitPhoto(upload({ meta: newMeta }), f.env, ctx, f.pano.fetch, NOW);
  assert.equal(res.status, 201);
  const body = await res.json() as { id: string; status: string; station: string };
  assert.equal(body.status, 'published'); // the same rule as on any station: trusted, on site
  assert.match(body.station, /^MAN-[0-9A-F]{10}$/);
  const st = f.db.sql.prepare('SELECT name, codes, lat, lon, source, status, added_by, added_at, reviewed_at FROM stations WHERE id = ?')
    .get(body.station) as Record<string, unknown>;
  assert.deepEqual({ ...st }, {
    name: 'Posto Novo', codes: 'AMD-99999', lat: 38.7, lon: -9.1,
    source: 'manual', status: 'active', added_by: 'u1', added_at: NOW.toISOString(), reviewed_at: null,
  });
  const ph = f.rows().get(body.id)!;
  assert.equal(ph.station_id, body.station);
  assert.equal(ph.status, 'published');
  assert.equal(f.db.sql.prepare(`SELECT value FROM import_state WHERE key = 'manual_changed'`).get()!.value, '1');
  assert.equal(f.r2.size, 3);
  assert.ok(f.licenseSet());

  // Duplicate photo with new_station is rejected (409) and creates NO second station.
  const dup = await submitPhoto(upload({ meta: { ...newMeta, new_station: { name: 'Outro', lat: 38.7, lon: -9.1 } } }), f.env, ctx, f.pano.fetch, NOW);
  assert.equal(dup.status, 409);
  assert.equal((f.db.sql.prepare(`SELECT COUNT(*) AS n FROM stations WHERE source = 'manual'`).get() as { n: number }).n, 1);
});

test('submitPhoto with new_station: R2 failure leaves no active station and does not bump manual_changed', async () => {
  const f = await fakes();
  f.env.STAGING = {
    ...f.env.STAGING!,
    put: async () => { throw new Error('r2 down'); },
    delete: async () => {},
  };
  const ctx = { waitUntil: (p: Promise<unknown>) => { f.waits.push(p); } };
  const newMeta = {
    new_station: { name: 'Posto Falhado', lat: 38.7, lon: -9.1 },
    kind: 'photo', license: true, no_people: true,
    taken_at: null, exif_lat: null, exif_lon: null,
  };
  const res = await submitPhoto(upload({ meta: newMeta }), f.env, ctx, f.pano.fetch, NOW);
  assert.equal(res.status, 502);
  await Promise.all(f.waits);
  assert.equal((f.db.sql.prepare(`SELECT COUNT(*) AS n FROM stations WHERE source = 'manual' AND status = 'active'`).get() as { n: number }).n, 0);
  assert.equal((f.db.sql.prepare(`SELECT COUNT(*) AS n FROM stations WHERE source = 'manual' AND status = 'failed'`).get() as { n: number }).n, 1);
  assert.equal(f.db.sql.prepare(`SELECT value FROM import_state WHERE key = 'manual_changed'`).get(), undefined);
});

test('submitPhoto with new_station: enforces the daily manual station cap (10/day) without leaving rows', async () => {
  const f = await fakes();
  for (let i = 0; i < 10; i++) {
    f.db.sql.exec(`INSERT INTO stations (id, name, lat, lon, source, status, added_by, added_at, updated_at)
      VALUES ('MAN-000000000${i}', 'S${i}', 38.7, -9.1, 'manual', 'active', 'u1', '${NOW.toISOString()}', 'x')`);
  }
  const ctx = { waitUntil: (p: Promise<unknown>) => { f.waits.push(p); } };
  const newMeta = {
    new_station: { name: 'Onze', lat: 38.7, lon: -9.1 },
    kind: 'photo', license: true, no_people: true,
    taken_at: null, exif_lat: null, exif_lon: null,
  };
  const res = await submitPhoto(upload({ meta: newMeta }), f.env, ctx, f.pano.fetch, NOW);
  assert.equal(res.status, 429);
  assert.deepEqual(await res.json(), { error: 'station_daily_limit' });
  assert.equal((f.db.sql.prepare(`SELECT COUNT(*) AS n FROM stations WHERE source = 'manual'`).get() as { n: number }).n, 10);
  assert.equal(f.rows().size, 0);
  assert.equal(f.db.sql.prepare(`SELECT value FROM import_state WHERE key = 'manual_changed'`).get(), undefined);
});

test('sweepStaging: marks abandoned uploading manual stations as failed alongside their photos', async () => {
  const db = d1();
  const now = new Date('2026-12-10T12:00:00Z');
  const twoHoursAgo = new Date(now.getTime() - 2 * 3600_000).toISOString();
  db.sql.exec(`
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('u1', 1, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO stations (id, name, lat, lon, source, status, added_by, added_at, updated_at)
      VALUES ('MAN-DEAD000001', 'Abandonado', 38.7, -9.1, 'manual', 'uploading', 'u1', '${twoHoursAgo}', '${twoHoursAgo}');
    INSERT INTO photos (id, station_id, uploader_id, status, created_at)
      VALUES ('p-dead', 'MAN-DEAD000001', 'u1', 'uploading', '${twoHoursAgo}');`);
  const env = { DB: db, STAGING: { put: async () => {}, delete: async () => {} } };
  assert.equal(await sweepStaging(env as never, now), 1);
  assert.equal((db.sql.prepare(`SELECT status FROM photos WHERE id = 'p-dead'`).get() as { status: string }).status, 'failed');
  assert.equal((db.sql.prepare(`SELECT status FROM stations WHERE id = 'MAN-DEAD000001'`).get() as { status: string }).status, 'failed');
});

test('sweepStaging: keeps staged files when a photo commits to pending after initial SELECT', async () => {
  const db = d1();
  const now = new Date('2026-12-10T12:00:00Z');
  const twoHoursAgo = new Date(now.getTime() - 2 * 3600_000).toISOString();
  db.sql.exec(`
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('u1', 1, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO stations (id, name, lat, lon, source, status, added_by, added_at, updated_at) VALUES
      ('MAN-RACE000001', 'Raced', 38.7, -9.1, 'manual', 'uploading', 'u1', '${twoHoursAgo}', '${twoHoursAgo}'),
      ('MAN-DEAD000002', 'Dead', 38.7, -9.1, 'manual', 'uploading', 'u1', '${twoHoursAgo}', '${twoHoursAgo}');
    INSERT INTO photos (id, station_id, uploader_id, status, created_at) VALUES
      ('p-raced', 'MAN-RACE000001', 'u1', 'uploading', '${twoHoursAgo}'),
      ('p-dead2', 'MAN-DEAD000002', 'u1', 'uploading', '${twoHoursAgo}');`);
  const deleted: string[] = [];
  const wrappedDb = {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      return {
        bind(...args: unknown[]) {
          const bound = stmt.bind(...args);
          return {
            async all<T>() {
              const out = await bound.all<T>();
              // Simulate submitPhoto finalizing p-raced right after sweepStaging's SELECT.
              if (sql.includes(`WHERE status IN ('uploading', 'failed')`)) {
                db.sql.exec(`
                  UPDATE stations SET status = 'active' WHERE id = 'MAN-RACE000001';
                  UPDATE photos SET status = 'pending' WHERE id = 'p-raced';`);
              }
              return out;
            },
            first: () => bound.first(),
            run: () => bound.run(),
          };
        },
      };
    },
  };
  const env = { DB: wrappedDb, STAGING: { put: async () => {}, delete: async (k: string | string[]) => { deleted.push(...[k].flat()); } } };
  assert.equal(await sweepStaging(env as never, now), 1);
  assert.deepEqual([...deleted].sort(), ['large/p-dead2.jpg', 'p-dead2/full.jpg', 'p-dead2/main.jpg', 'p-dead2/thumb.jpg']);
  assert.equal((db.sql.prepare(`SELECT status FROM photos WHERE id = 'p-raced'`).get() as { status: string }).status, 'pending');
  assert.equal((db.sql.prepare(`SELECT status FROM stations WHERE id = 'MAN-RACE000001'`).get() as { status: string }).status, 'active');
  assert.equal((db.sql.prepare(`SELECT status FROM photos WHERE id = 'p-dead2'`).get() as { status: string }).status, 'failed');
  assert.equal((db.sql.prepare(`SELECT status FROM stations WHERE id = 'MAN-DEAD000002'`).get() as { status: string }).status, 'failed');
});

test('submitPhoto with new_station: in-flight uploading station counts toward the daily cap', async () => {
  const f = await fakes();
  for (let i = 0; i < 9; i++) {
    f.db.sql.exec(`INSERT INTO stations (id, name, lat, lon, source, status, added_by, added_at, updated_at)
      VALUES ('MAN-000000000${i}', 'S${i}', 38.7, -9.1, 'manual', 'active', 'u1', '${NOW.toISOString()}', 'x')`);
  }
  let release!: () => void;
  let entered!: () => void;
  const inStaging = new Promise<void>((r) => { entered = r; });
  const gate = new Promise<void>((r) => { release = r; });
  let gated = false;
  f.env.STAGING = {
    ...f.env.STAGING!,
    async put(k: string, v: Uint8Array) {
      if (!gated) {
        gated = true;
        entered();
        await gate;
      }
      f.r2.set(k, v);
    },
    async delete(keys: string | string[]) { for (const k of [keys].flat()) f.r2.delete(k); },
  };
  const ctx = { waitUntil: (p: Promise<unknown>) => { f.waits.push(p); } };
  const meta1 = { new_station: { name: 'Dez', lat: 38.7, lon: -9.1 }, kind: 'photo', license: true, no_people: true };
  const meta2 = { new_station: { name: 'Onze', lat: 38.7, lon: -9.1 }, kind: 'photo', license: true, no_people: true };
  const first = submitPhoto(upload({ meta: meta1, full: jpeg(2048, 1536) }), f.env, ctx, f.pano.fetch, NOW);
  await inStaging;
  const second = await submitPhoto(upload({ meta: meta2, full: jpeg(2000, 1500) }), f.env, ctx, f.pano.fetch, NOW);
  assert.equal(second.status, 429);
  assert.deepEqual(await second.json(), { error: 'station_daily_limit' });
  release();
  const res1 = await first;
  assert.equal(res1.status, 201);
  assert.equal((f.db.sql.prepare(`SELECT COUNT(*) AS n FROM stations WHERE source = 'manual' AND status = 'active'`).get() as { n: number }).n, 10);
});

test('submitPhoto with new_station: never activates station if its photo was already failed before finalization', async () => {
  const f = await fakes();
  let failedPhoto = false;
  f.env.STAGING = {
    ...f.env.STAGING!,
    async put(k: string, v: Uint8Array) {
      f.r2.set(k, v);
      if (!failedPhoto) {
        failedPhoto = true;
        // Simulate a sweep marking the photo failed before the station row is touched.
        f.db.sql.exec(`UPDATE photos SET status = 'failed' WHERE status = 'uploading'`);
      }
    },
    async delete(keys: string | string[]) { for (const k of [keys].flat()) f.r2.delete(k); },
  };
  const ctx = { waitUntil: (p: Promise<unknown>) => { f.waits.push(p); } };
  const res = await submitPhoto(upload({
    meta: { new_station: { name: 'Corrida', lat: 38.7, lon: -9.1 }, kind: 'photo', license: true, no_people: true },
  }), f.env, ctx, f.pano.fetch, NOW);
  assert.equal(res.status, 400);
  await Promise.all(f.waits);
  assert.equal((f.db.sql.prepare(`SELECT COUNT(*) AS n FROM stations WHERE source = 'manual' AND status = 'active'`).get() as { n: number }).n, 0);
  assert.equal((f.db.sql.prepare(`SELECT COUNT(*) AS n FROM stations WHERE source = 'manual' AND status = 'failed'`).get() as { n: number }).n, 1);
  assert.equal(f.db.sql.prepare(`SELECT value FROM import_state WHERE key = 'manual_changed'`).get(), undefined);
});

test('submitPhoto with new_station: confirms committed photo and returns 201 if finalization batch throws after commit', async () => {
  const f = await fakes();
  const realBatch = f.db.batch.bind(f.db);
  let batchCalls = 0;
  f.env.DB = Object.assign(Object.create(Object.getPrototypeOf(f.db)), f.db, {
    async batch(stmts: Parameters<typeof realBatch>[0]) {
      batchCalls++;
      const out = await realBatch(stmts);
      if (batchCalls === 2) throw new Error('D1 connection lost after commit');
      return out;
    },
  });
  const ctx = { waitUntil: (p: Promise<unknown>) => { f.waits.push(p); } };
  const res = await submitPhoto(upload({
    meta: { new_station: { name: 'CommitAntesErro', lat: 38.7, lon: -9.1 }, kind: 'photo', license: true, no_people: true },
  }), f.env, ctx, f.pano.fetch, NOW);
  assert.equal(res.status, 201);
  const body = await res.json() as { id: string; status: string; station: string };
  assert.equal(body.status, 'pending');
  assert.match(body.station, /^MAN-[0-9A-F]{10}$/);
  await Promise.all(f.waits);
  assert.equal((f.db.sql.prepare(`SELECT COUNT(*) AS n FROM stations WHERE source = 'manual' AND status = 'active'`).get() as { n: number }).n, 1);
  assert.equal((f.db.sql.prepare(`SELECT COUNT(*) AS n FROM photos WHERE status = 'pending'`).get() as { n: number }).n, 1);
  assert.equal(f.r2.size, 3);
});

test('submitPhoto with new_station: cleanup keeps staged files if D1 status read fails after post-commit error', async () => {
  const f = await fakes();
  const realBatch = f.db.batch.bind(f.db);
  const realPrepare = f.db.prepare.bind(f.db);
  let batchCalls = 0;
  let failStatusRead = false;
  f.env.DB = Object.assign(Object.create(Object.getPrototypeOf(f.db)), f.db, {
    async batch(stmts: Parameters<typeof realBatch>[0]) {
      batchCalls++;
      const out = await realBatch(stmts);
      if (batchCalls === 2) {
        failStatusRead = true;
        throw new Error('D1 connection lost after commit');
      }
      return out;
    },
    prepare(sql: string) {
      if (failStatusRead && sql.includes('FROM photos WHERE id = ?')) {
        return {
          bind() {
            return {
              async first() { throw new Error('D1 still unreachable'); },
            };
          },
        } as unknown as ReturnType<typeof realPrepare>;
      }
      return realPrepare(sql);
    },
  });
  const ctx = { waitUntil: (p: Promise<unknown>) => { f.waits.push(p); } };
  const res = await submitPhoto(upload({
    meta: { new_station: { name: 'StatusReadFails', lat: 38.7, lon: -9.1 }, kind: 'photo', license: true, no_people: true },
  }), f.env, ctx, f.pano.fetch, NOW);
  assert.equal(res.status, 502);
  await Promise.all(f.waits);
  // Staged files and committed rows stay intact when status cannot be read.
  assert.equal((f.db.sql.prepare(`SELECT COUNT(*) AS n FROM stations WHERE source = 'manual' AND status = 'active'`).get() as { n: number }).n, 1);
  assert.equal((f.db.sql.prepare(`SELECT COUNT(*) AS n FROM photos WHERE status = 'pending'`).get() as { n: number }).n, 1);
  assert.equal(f.r2.size, 3);
});

test('submitPhoto with new_station: releases unstaged reservation if initial batch throws after commit', async () => {
  const f = await fakes();
  const realBatch = f.db.batch.bind(f.db);
  let batchCalls = 0;
  f.env.DB = Object.assign(Object.create(Object.getPrototypeOf(f.db)), f.db, {
    async batch(stmts: Parameters<typeof realBatch>[0]) {
      batchCalls++;
      const out = await realBatch(stmts);
      if (batchCalls === 1) throw new Error('D1 connection lost after reservation');
      return out;
    },
  });
  const ctx = { waitUntil: (p: Promise<unknown>) => { f.waits.push(p); } };
  const res = await submitPhoto(upload({
    meta: { new_station: { name: 'ReservaPerdida', lat: 38.7, lon: -9.1 }, kind: 'photo', license: true, no_people: true },
  }), f.env, ctx, f.pano.fetch, NOW);
  assert.equal(res.status, 503);
  await Promise.all(f.waits);
  assert.equal((f.db.sql.prepare(`SELECT COUNT(*) AS n FROM stations WHERE source = 'manual' AND status = 'failed'`).get() as { n: number }).n, 1);
  assert.equal((f.db.sql.prepare(`SELECT COUNT(*) AS n FROM photos WHERE status = 'failed'`).get() as { n: number }).n, 1);
  // A retry with the same file succeeds without 409 duplicate.
  f.env.DB = f.db as unknown as PhotoEnv['DB'];
  const retry = await submitPhoto(upload({
    meta: { new_station: { name: 'ReservaPerdida', lat: 38.7, lon: -9.1 }, kind: 'photo', license: true, no_people: true },
  }), f.env, ctx, f.pano.fetch, NOW);
  assert.equal(retry.status, 201);
});

// --- The 4096 px file, sent on its own before the photo ---

function largeRequest(bytes: Uint8Array, opts: { token?: string; origin?: string } = {}) {
  return new Request('https://olhaoposto.ocarroeletrico.com/api/v1/photos/large', {
    method: 'POST', body: bytes,
    headers: opts.token
      ? { authorization: `Bearer ${opts.token}`, 'content-type': 'image/jpeg' }
      : { origin: opts.origin ?? 'https://olhaoposto.ocarroeletrico.com', cookie: '__Host-oop_session=abc', 'content-type': 'image/jpeg' },
  });
}
const sendLarge = async (f: Fakes, req: Request) => {
  const res = await uploadLarge(req, f.env, NOW);
  return { status: res.status, body: await res.json() as Record<string, string> };
};

test('uploadLarge: the photo that names it keeps it, and it is what Panoramax gets', async () => {
  const f = await fakes({ role: 'moderator' });
  const big = jpeg(4096, 3072);
  const { status, body } = await sendLarge(f, largeRequest(big));
  assert.equal(status, 201);
  assert.deepEqual([...f.r2.keys()], [`incoming/${body.large}.jpg`]);
  const sent = await run(f, upload({ meta: { ...goodMeta, large: body.large } }));
  assert.equal(sent.body.status, 'published');
  const id = sent.body.id as string;
  assert.deepEqual([...f.r2.keys()].sort(), [`${id}/full.jpg`, `${id}/main.jpg`, `${id}/thumb.jpg`, `large/${id}.jpg`].sort());
  assert.deepEqual(f.r2.get(`large/${id}.jpg`), big);
  assert.deepEqual([...f.pano.pictures.values()].map((p) => p.bytes), [Array.from(big).join(',')]);
});

test('submitPhoto: without a larger file, Panoramax gets the 2048 px one', async () => {
  const f = await fakes({ role: 'moderator' });
  assert.equal((await run(f, upload())).body.status, 'published');
  assert.deepEqual([...f.pano.pictures.values()].map((p) => p.bytes), [Array.from(jpeg(2048, 1536)).join(',')]);
});

test('uploadLarge: the same doors as the photo, and only a clean JPEG larger than 2048 px', async () => {
  const f = await fakes();
  assert.equal((await sendLarge(f, largeRequest(jpeg(4096, 3072), { token: 'oop_abc' }))).status, 201);
  assert.equal((await sendLarge(f, largeRequest(jpeg(4096, 3072), { origin: 'https://evil.example' }))).status, 403);
  assert.equal((await sendLarge(f, largeRequest(jpeg(4096, 3072), { token: 'oop_nope' }))).status, 401);
  for (const bad of [jpeg(4097, 3072), jpeg(2048, 1536), jpeg(4096, 3072, EXIF), new Uint8Array([1, 2, 3])]) {
    assert.deepEqual(await sendLarge(f, largeRequest(bad)), { status: 400, body: { error: 'bad_photo' } });
  }
  assert.deepEqual(await sendLarge(f, largeRequest(new Uint8Array(6_000_001))), { status: 413, body: { error: 'too_large' } });
  assert.equal(f.r2.size, 1);
  const g = await fakes();
  delete (g.env as unknown as Record<string, unknown>).PANORAMAX_TOKEN;
  assert.equal((await sendLarge(g, largeRequest(jpeg(4096, 3072)))).status, 503);
});

test('uploadLarge: has a limit per minute of its own, not the photos\'', async () => {
  const f = await fakes();
  const keys: string[] = [];
  f.env.UPLOAD_LIMIT = { async limit({ key }: { key: string }) { keys.push(key); return { success: !key.startsWith('large:') }; } } as never;
  assert.deepEqual(await sendLarge(f, largeRequest(jpeg(4096, 3072))), { status: 429, body: { error: 'too_fast' } });
  assert.equal((await run(f, upload())).status, 201);
  assert.deepEqual(keys, ['large:u1', 'u1', 'ip:192.0.2.1']);
});

test('submitPhoto: a large file of someone else, of another shape or gone is refused, with nothing written', async () => {
  const f = await fakes();
  const send = async (large: string) => run(f, upload({ meta: { ...goodMeta, large } }));
  const none = '00000000-0000-4000-8000-000000000000';
  assert.deepEqual(await send(none), { status: 400, body: { error: 'bad_large' } });
  assert.deepEqual(await send('../x'), { status: 400, body: { error: 'bad_large' } });
  const square = (await sendLarge(f, largeRequest(jpeg(4096, 4096)))).body.large;
  assert.deepEqual(await send(square), { status: 400, body: { error: 'bad_photo' } });
  const mine = (await sendLarge(f, largeRequest(jpeg(4096, 3072)))).body.large;
  f.db.sql.exec(`INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('u2', 2, 'Rui', 'contributor', 'x', 'x');
    UPDATE sessions SET user_id = 'u2'`);
  assert.deepEqual(await send(mine), { status: 400, body: { error: 'bad_large' } });
  assert.equal(f.rows().size, 0);
});

test('submitPhoto: a concurrent upload racing at the daily cap cannot overshoot DAILY_LIMIT', async () => {
  const f = await fakes();
  const ins = f.db.sql.prepare(
    `INSERT INTO photos (id, station_id, uploader_id, status, created_at) VALUES (?, 'EZC-AMD-00051', 'u1', 'pending', ?)`,
  );
  for (let i = 0; i < DAILY_LIMIT.contributor - 1; i++) {
    ins.run(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, NOW.toISOString());
  }
  const origPrepare = f.db.prepare;
  let raced = false;
  f.db.prepare = ((q: string) => {
    if (!raced && q.startsWith('INSERT INTO photos')) {
      raced = true;
      ins.run('00000000-0000-4000-8000-999999999999', NOW.toISOString());
    }
    return origPrepare(q);
  }) as typeof origPrepare;
  const res = await run(f, upload());
  assert.deepEqual(res, { status: 429, body: { error: 'daily_limit' } });
  const total = (f.db.sql.prepare(`SELECT COUNT(*) AS n FROM photos WHERE uploader_id = 'u1'`).get() as { n: number }).n;
  assert.equal(total, DAILY_LIMIT.contributor);
});

test('sweepIncoming: deletes the large files whose photo never came, once an hour old', async () => {
  const f = await fakes();
  await sendLarge(f, largeRequest(jpeg(4096, 3072)));
  f.r2.set('large/p1.jpg', jpeg(4096, 3072));
  assert.equal(await sweepIncoming(f.env, new Date(NOW.getTime() + 59 * 60_000)), 0);
  assert.equal(await sweepIncoming(f.env, new Date(NOW.getTime() + 61 * 60_000)), 1);
  assert.deepEqual([...f.r2.keys()], ['large/p1.jpg']);
  assert.equal(await sweepIncoming({}, NOW), 0);
});

// A published photo with its 4096 px file, a moderator's own.
async function publishedLarge() {
  const f = await fakes({ role: 'moderator' });
  const { body } = await sendLarge(f, largeRequest(jpeg(4096, 3072)));
  const id = (await run(f, upload({ meta: { ...goodMeta, large: body.large } }))).body.id as string;
  f.pano.calls.length = 0;
  const sweep = (min: number) => sweepLarge(f.env, f.pano.fetch, new Date(NOW.getTime() + min * 60_000));
  return { f, id, sweep, has: () => f.r2.has(`large/${id}.jpg`) };
}

test('sweepLarge: once Panoramax says it has the photo, our 4096 px copy goes, and only that one', async () => {
  const { f, id, sweep } = await publishedLarge();
  assert.equal(await sweep(59), 0);
  assert.deepEqual(panoCalls(f), []);
  assert.equal(await sweep(61), 1);
  assert.equal(panoCalls(f).length, 1);
  assert.deepEqual([...f.r2.keys()].sort(), [`${id}/full.jpg`, `${id}/main.jpg`, `${id}/thumb.jpg`]);
  assert.equal(f.pano.pictures.size, 1);
  assert.equal(await sweep(61), 0);
  assert.equal(await sweepLarge({ DB: f.env.DB }, f.pano.fetch, NOW), 0);
});

test('sweepLarge: a photo Panoramax does not have keeps its copy, and is sent again', async () => {
  const { f, id, sweep, has } = await publishedLarge();
  // It cannot say: nothing changes.
  f.pano.fail = () => 502;
  assert.equal(await sweep(61), 0);
  const marks = () => (f.db.sql.prepare(`SELECT key FROM import_state WHERE key LIKE 'relocating:%'`).all() as { key: string }[]).map((r) => r.key);
  assert.deepEqual(marks(), []);
  f.pano.fail = () => null;
  f.pano.pictures.clear();
  assert.equal(await sweep(61), 0);
  assert.ok(has());
  assert.deepEqual(marks(), [`relocating:${id}`]);
  assert.equal(await relocatePhotos(f.env as never, f.pano.fetch, NOW), 1);
  assert.deepEqual([...f.pano.pictures.values()].map((x) => x.bytes), [Array.from(jpeg(4096, 3072)).join(',')]);
  assert.deepEqual(marks(), []);
  assert.equal(await sweep(61), 1);
});

test('sweepLarge: a photo waiting for a moderator, hidden, just approved or on its way to another gallery keeps its copy', async () => {
  const { f, sweep, has } = await publishedLarge();
  for (const status of ['pending', 'hidden']) {
    f.db.sql.exec(`UPDATE photos SET status = '${status}'`);
    assert.equal(await sweep(180), 0, status);
  }
  // Its file is hours old, but it was approved a moment ago: another approval may still be failing.
  f.db.sql.exec(`UPDATE photos SET status = 'published', approved_at = '${new Date(NOW.getTime() + 170 * 60_000).toISOString()}'`);
  assert.equal(await sweep(180), 0);
  // Its row names a set that is not the gallery of its station any more.
  f.db.sql.exec(`UPDATE photos SET approved_at = '${NOW.toISOString()}', panoramax_set = 'another'`);
  assert.equal(await sweep(180), 0);
  assert.ok(has());
  assert.deepEqual(panoCalls(f), []);
});

test('sweepLarge: what is left of a removed photo goes, without asking Panoramax', async () => {
  const { f, sweep, has } = await publishedLarge();
  f.db.sql.exec(`UPDATE photos SET status = 'removed'`);
  assert.equal(await sweep(61), 1);
  assert.ok(!has());
  assert.deepEqual(panoCalls(f), []);
});

test('sweepLarge: goes through every page of the listing, past copies that have to stay', async () => {
  const { f, id, sweep, has } = await publishedLarge();
  const asked: (string | undefined)[] = [];
  f.env.STAGING!.list = async ({ cursor }) => {
    asked.push(cursor);
    return cursor ? { objects: [{ key: `large/${id}.jpg`, uploaded: NOW }], truncated: false }
      : { objects: [{ key: 'large/waiting.jpg', uploaded: NOW }], truncated: true, cursor: 'c1' };
  };
  assert.equal(await sweep(61), 1);
  assert.deepEqual(asked, [undefined, 'c1']);
  assert.ok(!has());
});

test('submitPhoto: the same larger file is refused as a duplicate, even with another 2048 px one', async () => {
  const f = await fakes();
  const send = async (full: Uint8Array) => {
    const { body } = await sendLarge(f, largeRequest(jpeg(4096, 3072)));
    return run(f, upload({ full, meta: { ...goodMeta, large: body.large } }));
  };
  const first = await send(jpeg(2048, 1536));
  assert.equal(first.status, 201);
  assert.match(f.rows().get(first.body.id as string)!.large_sha256 as string, /^[0-9a-f]{64}$/);
  assert.deepEqual(await send(jpeg(2048, 1535)), { status: 409, body: { error: 'duplicate' } });
  // Once the first is gone, it can be sent again.
  f.db.sql.exec(`UPDATE photos SET status = 'removed'`);
  assert.equal((await send(jpeg(2048, 1535))).status, 201);
});
