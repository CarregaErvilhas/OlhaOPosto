import assert from 'node:assert/strict';
import { test } from 'node:test';

import { decide, putBack, stagingImage, type QueueRow } from '../src/moderation.ts';
import { photosView } from './inbox.ts';
import type { PhotoEnv } from '../src/photos.ts';
import { tokenHash } from '../src/auth.ts';
import { d1 } from './d1.ts';
import { callList, fakePanoramax } from './pano.ts';

const ID = '11111111-2222-3333-4444-555555555555';
const NOW = new Date('2026-11-25T12:00:00Z');

interface World {
  env: PhotoEnv;
  photo: { status: string; panoramax_set: string | null; approved_by?: unknown };
  r2: Set<string>;
  calls: { url: string; method: string; body?: string }[];
}

function world(opts: { role?: string | null; status?: string; set?: string | null } = {}): World {
  const w: World = {
    env: {} as PhotoEnv,
    photo: { status: opts.status ?? 'pending', panoramax_set: opts.set === undefined ? 'set-1' : opts.set },
    r2: new Set([`${ID}/main.jpg`, `${ID}/thumb.jpg`, `${ID}/full.jpg`]),
    calls: [],
  };
  const role = opts.role === undefined ? 'moderator' : opts.role;
  const stmt = (sql: string) => {
    let args: unknown[] = [];
    const s = {
      bind(...a: unknown[]) { args = a; return s; },
      async first<T>(): Promise<T | null> {
        if (sql.includes('FROM sessions')) return (role ? { id: 'mod', name: 'Mo', role } : null) as T;
        if (sql.includes('FROM photos')) {
          return (w.photo.status === 'pending' && args[0] === ID ? { panoramax_set: w.photo.panoramax_set, station_status: 'active' } : null) as T;
        }
        return null;
      },
      async run() {
        const to = sql.match(/SET status = '(\w+)'/)?.[1];
        if (sql.startsWith('UPDATE photos') && to && w.photo.status === 'pending' && args[args.length - 1] === ID) {
          w.photo.status = to;
          w.photo.approved_by = args[0];
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 0 } };
      },
      async all() { return { results: [] }; },
    };
    return s;
  };
  w.env = {
    DB: { prepare: stmt, batch: async () => {} },
    PANORAMAX_TOKEN: 'token', PANORAMAX_URL: 'https://pano.test',
    STAGING: {
      async get(k: string) { return w.r2.has(k) ? { body: new Blob(['jpeg']).stream(), httpEtag: '"e"' } : null; },
      async delete(keys: string[]) { for (const k of keys) w.r2.delete(k); },
    },
  } as unknown as PhotoEnv;
  return w;
}

const fetcher = (w: World, status = 200) => async (url: string, init?: RequestInit) => {
  w.calls.push({ url, method: init?.method ?? 'GET', body: init?.body as string | undefined });
  return new Response('{}', { status });
};

const post = (fields: Record<string, string>, origin = 'https://olhaoposto.ocarroeletrico.com') =>
  new Request('https://olhaoposto.ocarroeletrico.com/admin/decidir', {
    method: 'POST', headers: { origin, cookie: '__Host-oop_session=t' },
    body: new URLSearchParams(fields.action === 'approve' && !('sizes_ok' in fields) && !('sizes_reviewed' in fields)
      ? { sizes_ok: '1', ...fields } : fields),
  });

// --- approve and reject on the real SQL, with a fake Panoramax ---

const J = (w: number, h: number, mark = 0) => {
  const seg = (m: number, p: number[]) => [0xff, m, (p.length + 2) >> 8, (p.length + 2) & 0xff, ...p];
  return Uint8Array.from([
    0xff, 0xd8, ...seg(0xe0, [74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]), ...seg(0xdb, new Array(65).fill(1 + mark)),
    ...seg(0xc0, [8, h >> 8, h & 0xff, w >> 8, w & 0xff, 1, 1, 0x11, 0]), 0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, 0x34, 0xff, 0xd9,
  ]);
};

async function real(opts: { location?: boolean; legacy?: boolean } = {}) {
  const db = d1();
  db.sql.exec(`
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('mod', 1, 'Mo', 'moderator', 'x', 'x'), ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('${await tokenHash('t')}', 'mod', 'x', '2999-01-01');
    INSERT INTO locations (id, level, name, lat, lon, status, updated_at) VALUES ('HUB-w1', 'hub', 'Centro', 38.5, -9.25, 'active', 'x');
    INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, location_id, updated_at)
      VALUES ('EZC-AMD-00051', 'AMD-00051', 'EZC3', 'EZ', 'Posto', 38.5, -9.25, 'active', 'HUB-w1', 'x');
    INSERT INTO evses (station_id, point_id, evse_id, evse_compact, dc, updated_at)
      VALUES ('EZC-AMD-00051', 'AMD-1', 'PT*EZC*E*AMD*00051*1', 'PTEZCEAMD000511', 0, 'x');
    INSERT INTO photos (id, station_id, evse_compact, location_id, part, credit, uploader_id, taken_at, status, created_at, panoramax_set, panoramax_id)
      VALUES ('${ID}', 'EZC-AMD-00051', ${opts.location ? 'NULL' : "'PTEZCEAMD000511'"}, ${opts.location ? "'HUB-w1'" : 'NULL'},
              ${opts.location ? "'overview'" : 'NULL'}, 'Ana', 'ana', '2026-11-20T10:00:00', 'pending', '2026-11-24T10:00:00.000Z',
              ${opts.legacy ? "'old-set', 'old-pic'" : 'NULL, NULL'});`);
  const pano = fakePanoramax();
  pano.hd = (id) => (id === 'old-pic' ? J(2048, 1536, 3) : null);
  const staging = new Map<string, Uint8Array>([[`${ID}/main.jpg`, J(1024, 768)], [`${ID}/thumb.jpg`, J(400, 300)]]);
  if (!opts.legacy) staging.set(`${ID}/full.jpg`, J(2048, 1536));
  const pictures = new Set<string>();
  const env = {
    DB: db, PANORAMAX_TOKEN: 'token', PANORAMAX_URL: 'https://pano.test',
    PICTURES: { async head() { return null; }, async put(k: string) { pictures.add(k); }, async delete(keys: string[]) { for (const k of keys) pictures.delete(k); } },
    STAGING: {
      async get(k: string) { const b = staging.get(k); return b ? { arrayBuffer: async () => b.buffer, body: new Blob([b]).stream(), httpEtag: '"e"' } : null; },
      async put(k: string, v: Uint8Array) { staging.set(k, v); },
      async delete(keys: string[]) { for (const k of keys) staging.delete(k); },
    },
  } as unknown as PhotoEnv;
  const row = () => ({ ...db.sql.prepare('SELECT status, approved_by, panoramax_set, panoramax_id FROM photos WHERE id = ?').get(ID) }) as
    { status: string; approved_by: string | null; panoramax_set: string | null; panoramax_id: string | null };
  return { db, env, pano, staging, pictures, row };
}

test('approve: requires size verification or explicit review confirmation', async () => {
  const w = await real();
  const blocked = await decide(post({ photo: ID, action: 'approve', lang: 'pt', sizes_ok: '' }), w.env, w.pano.fetch, NOW);
  assert.equal(blocked.status, 303);
  assert.equal(blocked.headers.get('location'), '/admin/fila?erro=sizes');
  assert.equal(w.row().status, 'pending');
  assert.equal(w.pano.calls.length, 0);

  const reviewed = await decide(post({ photo: ID, action: 'approve', lang: 'pt', sizes_ok: '', sizes_reviewed: '1' }), w.env, w.pano.fetch, NOW);
  assert.equal(reviewed.status, 303);
  assert.equal(reviewed.headers.get('location'), '/admin/fila?ok=main');
  assert.equal(w.row().status, 'published');
});

test('queue card previews main.jpg with visible size links and review confirmation checkbox', () => {
  const html = photosView('pt', [{
    id: ID, station_id: 'EZC-AMD-00051', station_name: 'Posto', operator: null, evse_compact: null,
    credit: 'Ana', taken_at: null, exif_lat: null, exif_lon: null, distance_m: 10, created_at: '2026-11-24T10:00:00Z',
  }]);
  assert.ok(html.includes(`<img src="/admin/staging/${ID}/main.jpg"`));
  assert.ok(html.includes(`name="sizes_reviewed" value="1" required`));
  assert.ok(html.includes(`<strong>Tamanhos:</strong>`));
});

test('approve: into the station\'s gallery, made on its first photo, then published with who and when', async () => {
  const w = await real();
  const res = await decide(post({ photo: ID, action: 'approve', lang: 'pt' }), w.env, w.pano.fetch, NOW);
  assert.equal(res.headers.get('location'), '/admin/fila?ok=main');
  assert.deepEqual(callList(w.pano), [
    'POST /api/upload_sets', 'POST /api/upload_sets/set-1/files', 'POST /api/upload_sets/set-1/complete',
  ]);
  const set = w.pano.sets.get('set-1')!;
  assert.equal(set.title, 'OlhaOPosto EZC-AMD-00051');
  assert.equal(set.visibility, 'anyone');
  const created = JSON.parse(w.pano.calls[0].body!);
  assert.deepEqual([created.no_split, created.no_deduplication, created.sort_method], [true, true, 'filename-asc']);
  const pic = w.pano.pictures.get('pic-2')!;
  assert.equal(pic.name, `2-${ID}.jpg`);   // a socket photo: after the station photos
  assert.deepEqual([pic.lat, pic.lon, pic.takenAt], [38.5, -9.25, '2026-11-20T10:00:00Z']);
  assert.deepEqual(pic.semantics, [
    { key: 'osm|ref:EU:EVSE', value: 'PT*EZC*E*AMD*00051*1' },
    { key: 'OlhaOPosto|site', value: 'EZC-AMD-00051' },
    { key: 'OlhaOPosto|author', value: 'Ana' },
  ]);
  assert.deepEqual(w.row(), { status: 'published', approved_by: 'mod', panoramax_set: 'set-1', panoramax_id: 'pic-2' });
  assert.deepEqual(w.db.sql.prepare('SELECT kind, ref, upload_set, lat, lon FROM galleries').all().map((r) => ({ ...r })),
    [{ kind: 'station', ref: 'EZC-AMD-00051', upload_set: 'set-1', lat: 38.5, lon: -9.25 }]);
  // The static links come from the private copies, the 2048 px one too.
  assert.ok(w.pictures.has('EZC-AMD-00051.full.jpg') && w.pictures.has('PTEZCEAMD000511.full.jpg'));
  assert.equal(w.staging.size, 3);
});

test('approve: the next photo of the same station joins its gallery; a location photo goes to the location\'s, a few metres away', async () => {
  const w = await real({ location: true });
  // The station already has a gallery at the very point of the hub.
  w.db.sql.exec(`INSERT INTO galleries (kind, ref, upload_set, lat, lon, created_at) VALUES ('station', 'EZC-AMD-00051', 'set-9', 38.5, -9.25, 'x')`);
  await decide(post({ photo: ID, action: 'approve', lang: 'pt' }), w.env, w.pano.fetch, NOW);
  const g = w.db.sql.prepare(`SELECT upload_set, lat, lon FROM galleries WHERE kind = 'location'`).get() as { upload_set: string; lat: number; lon: number };
  assert.equal(w.pano.sets.get(g.upload_set)!.title, 'OlhaOPosto HUB-w1');
  assert.ok(g.lat > 38.5 && g.lon === -9.25);   // 3 m north
  const pic = w.pano.pictures.get(w.row().panoramax_id!)!;
  assert.equal(pic.name, `1-${ID}.jpg`);
  assert.deepEqual([pic.lat, pic.lon], [g.lat, g.lon]);
  assert.ok(pic.semantics.some((t) => t.key === 'OlhaOPosto|location' && t.value === 'HUB-w1'));
  // A second photo of the station goes into set-9, without making a set.
  const x = await real();
  x.db.sql.exec(`INSERT INTO galleries (kind, ref, upload_set, lat, lon, created_at) VALUES ('station', 'EZC-AMD-00051', 'set-9', 38.5, -9.25, 'x')`);
  x.pano.sets.set('set-9', { title: 't', visibility: 'anyone', files: [], completed: 1, deleted: false });
  await decide(post({ photo: ID, action: 'approve', lang: 'pt' }), x.env, x.pano.fetch, NOW);
  assert.deepEqual(callList(x.pano), ['POST /api/upload_sets/set-9/files', 'POST /api/upload_sets/set-9/complete']);
  assert.equal(x.row().panoramax_set, 'set-9');
});

test('approve: a photo sent before the galleries goes in from Panoramax\'s copy, and its own set goes', async () => {
  const w = await real({ legacy: true });
  w.pano.sets.set('old-set', { title: 'old', visibility: 'owner-only', files: [], completed: 1, deleted: false });
  const res = await decide(post({ photo: ID, action: 'approve', lang: 'pt' }), w.env, w.pano.fetch, NOW);
  assert.equal(res.headers.get('location'), '/admin/fila?ok=main');
  assert.deepEqual(callList(w.pano), [
    'GET /api/pictures/old-pic/hd.jpg', 'POST /api/upload_sets', 'POST /api/upload_sets/set-1/files',
    'POST /api/upload_sets/set-1/complete', 'DELETE /api/upload_sets/old-set',
  ]);
  assert.equal(w.row().panoramax_set, 'set-1');
  assert.ok(w.staging.has(`${ID}/full.jpg`));   // kept for next time
});

test('reject: staging copies deleted, row removed, Panoramax untouched', async () => {
  const w = await real();
  const res = await decide(post({ photo: ID, action: 'reject', reason: 'quality', lang: 'en' }), w.env, w.pano.fetch, NOW);
  assert.equal(res.headers.get('location'), '/en/admin/queue?ok=reject');
  assert.deepEqual(callList(w.pano), []);
  assert.equal(w.row().status, 'removed');
  assert.equal(w.staging.size, 0);
  // A photo sent before the galleries: its own hidden set is deleted (a 404 is fine).
  const old = await real({ legacy: true });
  await decide(post({ photo: ID, action: 'reject', reason: 'quality' }), old.env, old.pano.fetch, NOW);
  // Its picture by id too, in case the migration left it in a gallery (a 404 here).
  assert.deepEqual(callList(old.pano), [
    'DELETE /api/upload_sets/old-set', 'GET /api/pictures/old-pic',
    'DELETE /api/collections/00000000-0000-0000-0000-000000000000/items/old-pic',
  ]);
  assert.equal(old.row().status, 'removed');
  // A station with a gallery: the gallery is checked for a picture of this
  // photo left by an approval that failed halfway, and it goes.
  const left = await real();
  left.db.sql.exec(`INSERT INTO galleries (kind, ref, upload_set, lat, lon, created_at) VALUES ('station', 'EZC-AMD-00051', 'set-9', 38.5, -9.25, 'x')`);
  left.pano.sets.set('set-9', { title: 't', visibility: 'anyone', files: ['p1'], completed: 1, deleted: false });
  left.pano.pictures.set('p1', { id: 'p1', set: 'set-9', name: `2-${ID}.jpg`, lat: 0, lon: 0, takenAt: '', semantics: [], visibility: null, bytes: '' });
  await decide(post({ photo: ID, action: 'reject', reason: 'quality' }), left.env, left.pano.fetch, NOW);
  assert.deepEqual(callList(left.pano), ['GET /api/upload_sets/set-9/files', 'GET /api/pictures/p1', 'DELETE /api/collections/seq-set-9/items/p1']);
  assert.equal(left.pano.pictures.size, 0);
});

test('Panoramax failing changes nothing', async () => {
  for (const action of ['approve', 'reject']) {
    const w = await real({ legacy: true });
    w.pano.fail = () => 500;
    const res = await decide(post({ photo: ID, action, reason: 'quality' }), w.env, w.pano.fetch, NOW);
    assert.equal(res.headers.get('location'), '/admin/fila?erro=panoramax');
    assert.equal(w.row().status, 'pending');
    assert.equal(w.staging.size, 2);
  }
  // The same file already in another photo: a duplicate, to reject.
  const d = await real();
  d.pano.pictures.set('other', { id: 'other', set: 'set-x', name: 'x.jpg', lat: 0, lon: 0, takenAt: '', semantics: [], visibility: null, bytes: Array.from(J(2048, 1536)).join(',') });
  const res = await decide(post({ photo: ID, action: 'approve', lang: 'pt' }), d.env, d.pano.fetch, NOW);
  assert.equal(res.headers.get('location'), '/admin/fila?erro=duplicate');
  assert.equal(d.row().status, 'pending');
});

test('refusals: role, origin, decided already, bad input', async () => {
  const c = world({ role: 'trusted' });
  assert.equal((await decide(post({ photo: ID, action: 'approve' }), c.env, fetcher(c), NOW)).status, 403);
  const x = world();
  assert.equal((await decide(post({ photo: ID, action: 'approve' }, 'https://evil.example'), x.env, fetcher(x), NOW)).status, 403);
  const done = world({ status: 'published' });
  assert.equal((await decide(post({ photo: ID, action: 'reject', reason: 'quality' }), done.env, fetcher(done), NOW)).headers.get('location'), '/admin/fila?erro=stale');
  const bad = world();
  assert.equal((await decide(post({ photo: ID, action: 'delete' }), bad.env, fetcher(bad), NOW)).headers.get('location'), '/admin/fila?erro=bad');
  const anon = world({ role: null });
  assert.match((await decide(post({ photo: ID, action: 'approve' }), anon.env, fetcher(anon), NOW)).headers.get('location')!, /^\/auth\/osm\/login/);
  assert.deepEqual([...c.calls, ...x.calls, ...done.calls, ...bad.calls, ...anon.calls], []);
});

test('staging images: moderators only, strict paths', async () => {
  const req = new Request('https://olhaoposto.ocarroeletrico.com/x', { headers: { cookie: '__Host-oop_session=t' } });
  const ok = await stagingImage(req, world().env, `${ID}/thumb.jpg`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'image/jpeg');
  assert.match(ok.headers.get('cache-control')!, /no-store/);
  assert.equal((await stagingImage(req, world({ role: 'contributor' }).env, `${ID}/thumb.jpg`)).status, 403);
  // The full size is published too (src/publish.ts), so moderators can open it.
  assert.equal((await stagingImage(req, world().env, `${ID}/full.jpg`)).status, 200);
  assert.equal((await stagingImage(req, world({ role: 'contributor' }).env, `${ID}/full.jpg`)).status, 403);
  assert.equal((await stagingImage(req, world().env, `${ID}/original.jpg`)).status, 404);
  // The size that goes to Panoramax: the larger file, or the full one of a photo that has none.
  const asked: string[] = [];
  const both = world();
  const get = (both.env.STAGING as unknown as { get(k: string): Promise<unknown> }).get;
  (both.env.STAGING as unknown as { get: unknown }).get = async (k: string) => { asked.push(k); return get(k); };
  assert.equal((await stagingImage(req, both.env, `${ID}/large.jpg`)).status, 200);
  assert.deepEqual(asked, [`${ID}/full.jpg`]);
  both.r2.add(`large/${ID}.jpg`);
  const { DB } = both.env as unknown as { DB: { prepare(q: string): unknown } };
  const { prepare } = DB;
  DB.prepare = (q: string) => (q.startsWith('SELECT status, panoramax_id, large_sha256')
    ? { bind: () => ({ first: async () => ({ status: 'pending', panoramax_id: null, large_sha256: 'x' }) }) } : prepare(q));
  asked.length = 0;
  assert.equal((await stagingImage(req, both.env, `${ID}/large.jpg`)).status, 200);
  assert.deepEqual(asked, [`large/${ID}.jpg`]);
  assert.equal((await stagingImage(req, world({ role: 'contributor' }).env, `${ID}/large.jpg`)).status, 403);
  assert.equal((await stagingImage(req, world().env, `../${ID}/main.jpg`)).status, 404);
});

const row = (over: Partial<QueueRow>): QueueRow => ({
  id: ID, station_id: 'EZC-AMD-00051', station_name: 'Posto <b>', operator: 'EDP', evse_compact: null,
  credit: '<i>Ana</i>', taken_at: null, exif_lat: null, exif_lon: null, distance_m: null,
  created_at: '2026-11-25T10:00:00.000Z', ...over,
});

test('waiting photos: escapes, warns on no GPS and far photos', () => {
  const html = photosView('pt', [row({}), row({ distance_m: 1200, exif_lat: 38.7, exif_lon: -9.2 }), row({ distance_m: 40 })]);
  assert.ok(!html.includes('<i>Ana</i>') && !html.includes('Posto <b>'));
  assert.ok(html.includes('Sem GPS'));
  assert.ok(html.includes('A 1200 m do posto: pode ser de outro.'));
  assert.ok(html.includes('A 40 m do posto.'));
  // The click opens the size that goes to Panoramax, and the page checks them all.
  assert.ok(html.includes(`href="/admin/staging/${ID}/large.jpg" target="_blank" rel="noopener" title=`));
  assert.ok(html.includes(`href="/admin/staging/${ID}/full.jpg"`));
  assert.ok(html.includes(`data-staged="/admin/staging/${ID}/"`));
  assert.match(html, /data-mismatch hidden/);
  assert.match(html, /data-unverified hidden>Não foi possível verificar/);
  assert.match(photosView('en', [row({})]), /data-unverified hidden>Could not check/);
  assert.equal(html.match(/action="\/admin\/decidir\?v=fotos"/g)?.length, 6);
  assert.ok(photosView('en', []).includes('Nothing to do here.'));
});

test('approve: D1 refusing the write takes the picture out, and puts it back when another approval published it meanwhile', async () => {
  const refuse = (w: Awaited<ReturnType<typeof real>>) => {
    let refused = false;
    const db = w.env.DB as unknown as { prepare: (sql: string) => unknown };
    const prepare = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      if (!refused && sql.includes("SET status = 'published'")) {
        refused = true;
        return { bind: () => ({ run: async () => { throw new Error('D1 daily limit'); } }) };
      }
      return prepare(sql);
    };
  };
  // Alone: the picture leaves the gallery and the photo stays pending.
  const w = await real();
  refuse(w);
  const res = await decide(post({ photo: ID, action: 'approve', lang: 'pt' }), w.env, w.pano.fetch, NOW);
  assert.equal(res.headers.get('location'), '/admin/fila?erro=approve_failed');
  assert.equal(w.row().status, 'pending');
  assert.equal(w.pano.pictures.size, 0);
  // Another approval publishes the same picture between the status read
  // and the delete: the photo goes into the gallery again, under its row.
  const x = await real();
  refuse(x);
  x.pano.fail = (method, path) => {
    const m = path.match(/^\/api\/collections\/[^/]+\/items\/([^/]+)$/);
    if (method === 'DELETE' && m && x.row().status === 'pending') {
      x.db.sql.prepare(`UPDATE photos SET status = 'published', approved_by = 'mod', panoramax_set = 'set-1', panoramax_id = ? WHERE id = ?`)
        .run(m[1], ID);
    }
    return null;
  };
  await decide(post({ photo: ID, action: 'approve', lang: 'pt' }), x.env, x.pano.fetch, NOW);
  const row = x.row();
  assert.equal(row.status, 'published');
  assert.notEqual(row.panoramax_id, 'pic-2');
  assert.ok(x.pano.pictures.has(row.panoramax_id!));
  assert.deepEqual([...x.pano.pictures.keys()], [row.panoramax_id]);
});

test('approve: a picture found in the gallery that a failed approval deletes before this write goes in again', async () => {
  const w = await real();
  w.db.sql.exec(`INSERT INTO galleries (kind, ref, upload_set, lat, lon, created_at) VALUES ('station', 'EZC-AMD-00051', 'set-9', 38.5, -9.25, 'x')`);
  w.pano.sets.set('set-9', { title: 't', visibility: 'anyone', files: ['left'], completed: 1, deleted: false });
  w.pano.pictures.set('left', { id: 'left', set: 'set-9', name: `2-${ID}.jpg`, lat: 0, lon: 0, takenAt: '', semantics: [], visibility: null, bytes: Array.from(J(2048, 1536)).join(',') });
  // The other approval deletes it right after this one found it.
  w.pano.fail = (method, path) => {
    if (method === 'POST' && path.endsWith('/complete')) w.pano.pictures.delete('left');
    return null;
  };
  await decide(post({ photo: ID, action: 'approve', lang: 'pt' }), w.env, w.pano.fetch, NOW);
  const row = w.row();
  assert.equal(row.status, 'published');
  assert.notEqual(row.panoramax_id, 'left');
  assert.ok(w.pano.pictures.has(row.panoramax_id!));
});

test('putBack: when it cannot, the cron is told to send the photo again', async () => {
  const w = await real();
  w.db.sql.exec(`UPDATE photos SET status = 'published', panoramax_set = 'set-9', panoramax_id = 'gone'`);
  w.pano.fail = () => 500;
  const photo = { ...(w.db.sql.prepare('SELECT * FROM photos').get() as object) } as Parameters<typeof putBack>[2];
  await putBack(w.env, w.pano.fetch, { ...photo, panoramax_id: null }, 'gone', NOW);
  const keys = w.db.sql.prepare(`SELECT key FROM import_state WHERE key LIKE 'reloc%' ORDER BY key`).all() as { key: string }[];
  assert.deepEqual(keys.map((k) => k.key), ['relocate_pending', `relocating:${ID}`]);
});

test('putBack: when another putBack wrote the same picture on the row first, it stays', async () => {
  const w = await real();
  w.db.sql.exec(`INSERT INTO galleries (kind, ref, upload_set, lat, lon, created_at) VALUES ('station', 'EZC-AMD-00051', 'set-9', 38.5, -9.25, 'x')`);
  w.pano.sets.set('set-9', { title: 't', visibility: 'anyone', files: [], completed: 1, deleted: false });
  w.db.sql.exec(`UPDATE photos SET status = 'published', panoramax_set = 'set-9', panoramax_id = 'gone'`);
  // The other putBack reuses this upload and writes it on the row first.
  w.pano.fail = (method, path) => {
    if (method === 'POST' && path.endsWith('/complete')) {
      const id = [...w.pano.pictures.keys()][0];
      w.db.sql.exec(`UPDATE photos SET panoramax_id = '${id}'`);
    }
    return null;
  };
  const photo = { ...(w.db.sql.prepare('SELECT * FROM photos').get() as object) } as Parameters<typeof putBack>[2];
  await putBack(w.env, w.pano.fetch, photo, 'gone', NOW);
  const id = w.row().panoramax_id!;
  assert.notEqual(id, 'gone');
  assert.ok(w.pano.pictures.has(id));
});

test('reject: a picture it took for a leftover that an approval in flight then published goes back in', async () => {
  const w = await real();
  w.db.sql.exec(`INSERT INTO galleries (kind, ref, upload_set, lat, lon, created_at) VALUES ('station', 'EZC-AMD-00051', 'set-9', 38.5, -9.25, 'x')`);
  w.pano.sets.set('set-9', { title: 't', visibility: 'anyone', files: ['fresh'], completed: 1, deleted: false });
  w.pano.pictures.set('fresh', { id: 'fresh', set: 'set-9', name: `2-${ID}.jpg`, lat: 0, lon: 0, takenAt: '', semantics: [], visibility: null, bytes: 'f' });
  // The approval that uploaded it publishes right after the rejection deletes it.
  w.pano.fail = (method, path) => {
    if (method === 'DELETE' && path.endsWith('/fresh')) {
      w.db.sql.exec(`UPDATE photos SET status = 'published', panoramax_set = 'set-9', panoramax_id = 'fresh'`);
    }
    return null;
  };
  const res = await decide(post({ photo: ID, action: 'reject', reason: 'quality', lang: 'pt' }), w.env, w.pano.fetch, NOW);
  assert.equal(res.headers.get('location'), '/admin/fila?erro=stale');
  const row = w.row();
  assert.equal(row.status, 'published');
  assert.notEqual(row.panoramax_id, 'fresh');
  assert.ok(w.pano.pictures.has(row.panoramax_id!));
});

test('reject: stopped by a gallery Panoramax cannot read, it still puts back a picture an approval published meanwhile', async () => {
  const w = await real();
  w.db.sql.exec(`
    INSERT INTO galleries (kind, ref, upload_set, lat, lon, created_at) VALUES
      ('station', 'EZC-AMD-00051', 'set-9', 38.5, -9.25, 'x'), ('location', 'HUB-w1', 'set-L', 38.5, -9.25, 'x');
    INSERT INTO photo_moves (photo_id, from_category, from_station, from_location, to_category, to_station, moved_by, moved_at)
      VALUES ('${ID}', 'local', 'EZC-AMD-00051', 'HUB-w1', 'tomada', 'EZC-AMD-00051', 'mod', 'x');`);
  w.pano.sets.set('set-9', { title: 't', visibility: 'anyone', files: ['fresh'], completed: 1, deleted: false });
  w.pano.sets.set('set-L', { title: 'l', visibility: 'anyone', files: [], completed: 1, deleted: false });
  w.pano.pictures.set('fresh', { id: 'fresh', set: 'set-9', name: `2-${ID}.jpg`, lat: 0, lon: 0, takenAt: '', semantics: [], visibility: null, bytes: 'f' });
  w.pano.fail = (method, path) => {
    if (method === 'DELETE' && path.endsWith('/fresh')) {
      w.db.sql.exec(`UPDATE photos SET status = 'published', panoramax_set = 'set-9', panoramax_id = 'fresh'`);
    }
    return method === 'GET' && path === '/api/upload_sets/set-L/files' ? 500 : null;
  };
  const res = await decide(post({ photo: ID, action: 'reject', reason: 'quality', lang: 'pt' }), w.env, w.pano.fetch, NOW);
  assert.equal(res.headers.get('location'), '/admin/fila?erro=panoramax');
  const row = w.row();
  assert.equal(row.status, 'published');
  assert.notEqual(row.panoramax_id, 'fresh');
  assert.ok(w.pano.pictures.has(row.panoramax_id!));
});

test('staging images: the 2048 px of a pending photo from before the galleries comes from Panoramax, never kept', async () => {
  const req = new Request('https://olhaoposto.ocarroeletrico.com/x', { headers: { cookie: '__Host-oop_session=t' } });
  const w = world();
  w.r2.delete(`${ID}/full.jpg`);
  const seg = (m: number, p: number[]) => [0xff, m, (p.length + 2) >> 8, (p.length + 2) & 0xff, ...p];
  const hd = Uint8Array.from([
    0xff, 0xd8, ...seg(0xe0, [74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]), ...seg(0xdb, new Array(65).fill(1)),
    ...seg(0xc0, [8, 0, 10, 0, 10, 1, 1, 0x11, 0]), 0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, 0x34, 0xff, 0xd9,
  ]);
  const env = w.env as unknown as { DB: { prepare(q: string): unknown }; STAGING: Record<string, unknown> };
  const prepare = env.DB.prepare;
  let row: Record<string, unknown> | null = { status: 'pending', panoramax_id: 'pic-1', large_sha256: null };
  env.DB.prepare = (q: string) => q.startsWith('SELECT status, panoramax_id, large_sha256')
    ? { bind: () => ({ first: async () => (row && q.includes(`'${row.status}'`) ? row : null) }) }
    : prepare(q);
  const kept: string[] = [];
  env.STAGING.put = async (k: string) => { kept.push(k); };
  const asked: string[] = [];
  const fetcher = async (url: string) => { asked.push(url); return new Response(hd); };
  const r = await stagingImage(req, w.env, `${ID}/full.jpg`, fetcher);
  assert.equal(r.status, 200);
  assert.ok(asked.some((u) => u.endsWith('/api/pictures/pic-1/hd.jpg')), asked.join());
  // Never written back: a refusal during the download would find it restored.
  assert.deepEqual(kept, []);
  // Published or hidden too: the page that blurs one opens it (src/blur.ts).
  row = { status: 'published', panoramax_id: 'pic-1', large_sha256: null };
  assert.equal((await stagingImage(req, w.env, `${ID}/full.jpg`, fetcher)).status, 200);
  // Its larger file, only on Panoramax by then, before our 2048 px copy.
  w.r2.add(`${ID}/full.jpg`);
  row = { status: 'published', panoramax_id: 'pic-1', large_sha256: 'x' };
  assert.deepEqual(new Uint8Array(await (await stagingImage(req, w.env, `${ID}/large.jpg`, fetcher)).arrayBuffer()), hd);
  w.r2.delete(`${ID}/full.jpg`);
  assert.deepEqual(kept, []);
  // Never one that was removed.
  row = { status: 'removed', panoramax_id: 'pic-1', large_sha256: null };
  assert.equal((await stagingImage(req, w.env, `${ID}/full.jpg`, fetcher)).status, 404);
  // The other sizes have no such fallback.
  w.r2.delete(`${ID}/main.jpg`);
  assert.equal((await stagingImage(req, w.env, `${ID}/main.jpg`, fetcher)).status, 404);
});
