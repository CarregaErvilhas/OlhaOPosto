// Bulk approve in the queue (src/moderation.ts, approveMany), on the real SQL.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { tokenHash } from '../src/auth.ts';
import { BULK_LIMIT, approveMany, bulkFailures, decide, type QueueRow } from '../src/moderation.ts';
import { photosView } from './inbox.ts';
import type { PublishEnv } from '../src/publish.ts';
import { d1 } from './d1.ts';
import { callList, fakePanoramax } from './pano.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const NOW = new Date('2026-12-01T12:00:00Z');
const id = (i: number) => `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`;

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

// n pending socket photos, each on its own station with no main photo yet:
// every approval also publishes two main photos. legacy: sent before the
// galleries, so the 2048 px file is only on Panoramax and each has its own
// set (the worst case); galleries: each station already has one (gal-i).
async function world(n: number, opts: {
  failGallery?: number; throwOn?: string; failBack?: boolean; noMain?: boolean; legacy?: boolean; galleries?: boolean;
} = {}) {
  const db = d1();
  const rows: string[] = [];
  for (let i = 1; i <= n; i++) {
    const st = `EZC-AMD-${String(i).padStart(5, '0')}`;
    const ev = `PTEZCEAMD${String(i).padStart(5, '0')}1`;
    rows.push(`
      INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, updated_at) VALUES ('${st}', 'AMD-${i}', 'EZC3', 'EZ', 'Posto ${i}', 38.5, ${-9.25 + i / 100}, 'active', 'x');
      INSERT INTO evses (station_id, point_id, evse_id, evse_compact, dc, updated_at) VALUES ('${st}', 'AMD-${i}-1', 'PT*EZC*E*AMD*${i}*1', '${ev}', 0, 'x');
      INSERT INTO photos (id, station_id, evse_compact, panoramax_set, panoramax_id, credit, uploader_id, status, created_at)
        VALUES ('${id(i)}', '${st}', '${ev}', ${opts.legacy ? `'old-${i}', 'oldpic-${i}'` : 'NULL, NULL'}, 'Ana', 'ana', 'pending', '2026-11-30T10:00:0${i % 10}Z');
      ${opts.galleries ? `INSERT INTO galleries (kind, ref, upload_set, lat, lon, created_at) VALUES ('station', '${st}', 'gal-${i}', 38.5, ${-9.25 + i / 100}, 'x');` : ''}`);
  }
  db.sql.exec(`
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('mod', 1, 'Mo', 'moderator', 'x', 'x'), ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES
      ('${await tokenHash('m')}', 'mod', 'x', '2999-01-01'), ('${await tokenHash('a')}', 'ana', 'x', '2999-01-01');
    ${rows.join('\n')}`);
  const pano = fakePanoramax();
  const staging = new Map<string, Uint8Array>();
  for (let i = 1; i <= n; i++) {
    if (!opts.noMain) staging.set(`${id(i)}/main.jpg`, jpeg(1024, 768));
    staging.set(`${id(i)}/thumb.jpg`, jpeg(400, 300));
    // Each photo its own file: Panoramax refuses the same file twice.
    if (!opts.legacy) staging.set(`${id(i)}/full.jpg`, jpeg(2048, 1536 - i));
    if (opts.galleries) pano.sets.set(`gal-${i}`, { title: 'g', visibility: 'anyone', files: [], completed: 1, deleted: false });
    if (opts.legacy) pano.sets.set(`old-${i}`, { title: 'old', visibility: 'owner-only', files: [], completed: 1, deleted: false });
  }
  pano.hd = (pic) => (/^oldpic-\d+$/.test(pic) ? jpeg(2048, 1536 - Number(pic.slice(7))) : null);
  pano.fail = (method, path) => {
    if (opts.failGallery && path === `/api/upload_sets/gal-${opts.failGallery}/files`) return 500;
    if (opts.failBack && method === 'DELETE') return 500;
    return null;
  };
  const r2 = new Set<string>();
  // A D1 that throws on the approval UPDATE of one photo, like a daily limit
  // reached halfway through.
  const DB = opts.throwOn
    ? {
      ...db,
      prepare(sql: string) {
        const s = db.prepare(sql);
        const run = s.run.bind(s);
        let args: unknown[] = [];
        const bind = s.bind.bind(s);
        return Object.assign(s, {
          bind(...a: unknown[]) { args = a; bind(...a); return this; },
          async run() {
            if (sql.startsWith(`UPDATE photos SET status = 'published'`) && args[4] === opts.throwOn) throw new Error('D1_ERROR: limit');
            return run();
          },
        });
      },
    }
    : db;
  const env = {
    DB,
    PANORAMAX_TOKEN: 'token',
    PANORAMAX_URL: 'https://pano.test',
    CF_ZONE_ID: 'zone',
    CF_CACHE_PURGE_TOKEN: 'purge',
    PICTURES: { async head() { return null; },
      async put(k: string) { r2.add(k); },
      async delete(keys: string[]) { for (const k of keys) r2.delete(k); },
    },
    STAGING: {
      async get(k: string) { const b = staging.get(k); return b ? { arrayBuffer: async () => b.buffer } : null; },
      async put(k: string, v: Uint8Array) { staging.set(k, v); },
      async delete() {},
    },
  } as unknown as PublishEnv;
  const status = (i: number) => (db.sql.prepare('SELECT status FROM photos WHERE id = ?').get(id(i)) as { status: string }).status;
  return { db, env, calls: pano.calls, fetcher: pano.fetch, pano, r2, status };
}

const post = (ids: string[], o: { who?: string; origin?: string; lang?: string; categoria?: string; verified?: string[] } = {}) => {
  const body = new URLSearchParams({ lang: o.lang ?? 'pt' });
  if (o.categoria) body.set('categoria', o.categoria);
  for (const x of ids) body.append('photo', x);
  for (const x of (o.verified ?? ids)) body.append('verified', x);
  return new Request(`${SITE}/admin/aprovar-varias`, {
    method: 'POST', headers: { origin: o.origin ?? SITE, cookie: `__Host-oop_session=${o.who ?? 'm'}` }, body,
  });
};
const query = (res: Response) => new URL(res.headers.get('location')!, SITE).searchParams;

test(`bulk: ${BULK_LIMIT} photos, worst case, at most 6 external requests each`, async () => {
  const w = await world(BULK_LIMIT, { legacy: true });
  const ids = Array.from({ length: BULK_LIMIT }, (_, i) => id(i + 1));
  const res = await approveMany(post(ids), w.env, w.fetcher, NOW);
  assert.equal(res.status, 303);
  const q = query(res);
  assert.equal(q.get('lote'), String(BULK_LIMIT));
  assert.equal(q.get('principais'), String(BULK_LIMIT));
  assert.equal(q.get('falhou'), null);
  for (let i = 1; i <= BULK_LIMIT; i++) assert.equal(w.status(i), 'published');
  // The 2048 px file from Panoramax, the new gallery, the file, its
  // completion, the old set deleted, the purge: 6 per photo, 48 of the 50.
  assert.equal(w.calls.length, 6 * BULK_LIMIT);
  assert.ok(w.calls.length <= 50);
  assert.deepEqual(w.calls.slice(0, 6).map((c) => `${c.method} ${c.path}`), [
    'GET /api/pictures/oldpic-1/hd.jpg', 'POST /api/upload_sets', 'POST /api/upload_sets/set-1/files',
    'POST /api/upload_sets/set-1/complete', 'DELETE /api/upload_sets/old-1', 'POST https://api.cloudflare.com/client/v4/zones/zone/purge_cache',
  ]);
  // A photo sent now into a station that has its gallery: 3.
  const x = await world(1, { galleries: true });
  await approveMany(post([id(1)]), x.env, x.fetcher, NOW);
  assert.equal(x.calls.length, 3);
  // Socket and station both get their main photo, in three sizes.
  assert.equal(w.r2.size, BULK_LIMIT * 2 * 3);
  const points = w.db.sql.prepare(`SELECT COUNT(*) AS n FROM points WHERE user_id = 'ana'`).get() as { n: number };
  assert.ok(points.n >= BULK_LIMIT);
  const by = w.db.sql.prepare(`SELECT DISTINCT approved_by AS b FROM photos`).all() as { b: string }[];
  assert.deepEqual(by.map((r) => r.b), ['mod']);
});

test('bulk: a photo Panoramax refuses stays pending, the others are approved', async () => {
  const w = await world(3, { galleries: true, failGallery: 2 });
  const q = query(await approveMany(post([id(1), id(2), id(3)]), w.env, w.fetcher, NOW));
  assert.equal(q.get('lote'), '2');
  assert.equal(q.get('falhou'), `${id(2)}:panoramax`);
  assert.deepEqual([w.status(1), w.status(2), w.status(3)], ['published', 'pending', 'published']);
});

test('bulk: one already decided is reported, not counted', async () => {
  const w = await world(2);
  w.db.sql.exec(`UPDATE photos SET status = 'removed' WHERE id = '${id(1)}'`);
  const q = query(await approveMany(post([id(1), id(2)]), w.env, w.fetcher, NOW));
  assert.equal(q.get('lote'), '1');
  assert.equal(q.get('falhou'), `${id(1)}:stale`);
  assert.equal(w.status(1), 'removed');
  assert.equal(w.pano.pictures.size, 1);
});

test('bulk: a D1 error stops the loop; the rest are not tried', async () => {
  const w = await world(3, { throwOn: id(2), galleries: true });
  const q = query(await approveMany(post([id(1), id(2), id(3)]), w.env, w.fetcher, NOW));
  assert.equal(q.get('lote'), '1');
  assert.equal(q.get('falhou'), `${id(2)}:failed,${id(3)}:skipped`);
  assert.deepEqual([w.status(1), w.status(2), w.status(3)], ['published', 'pending', 'pending']);
  assert.ok(!w.calls.some((c) => c.path.includes('gal-3')));
  // The picture of the photo that hit the error comes out of its gallery.
  assert.deepEqual(w.pano.sets.get('gal-2')!.files.filter((f) => w.pano.pictures.has(f)), []);
  assert.deepEqual(w.calls.slice(-2).map((c) => c.method), ['GET', 'DELETE']);
  // Panoramax refusing that too: reported as maybe public.
  const x = await world(1, { throwOn: id(1), failBack: true, galleries: true });
  assert.equal(query(await approveMany(post([id(1)]), x.env, x.fetcher, NOW)).get('falhou'), `${id(1)}:exposed`);
  assert.equal(x.status(1), 'pending');
});

test('bulk: approved, but the main-photo copy failed', async () => {
  const w = await world(2, { noMain: true });
  const q = query(await approveMany(post([id(1), id(2)]), w.env, w.fetcher, NOW));
  assert.equal(q.get('lote'), '2');
  assert.equal(q.get('sem_link'), '2');
  assert.equal(q.get('principais'), null);
  assert.equal(w.r2.size, 0);
  assert.deepEqual([w.status(1), w.status(2)], ['published', 'published']);
});

test('bulk: refusals change nothing and call nothing', async () => {
  const w = await world(BULK_LIMIT + 1);
  const all = Array.from({ length: BULK_LIMIT + 1 }, (_, i) => id(i + 1));
  assert.equal(query(await approveMany(post(all), w.env, w.fetcher, NOW)).get('erro'), 'bulk_limit');
  assert.equal(query(await approveMany(post([]), w.env, w.fetcher, NOW)).get('erro'), 'bulk_none');
  assert.equal(query(await approveMany(post([id(1), 'x; DROP TABLE photos']), w.env, w.fetcher, NOW)).get('erro'), 'bad');
  assert.equal((await approveMany(post([id(1)], { origin: 'https://evil.example' }), w.env, w.fetcher, NOW)).status, 403);
  assert.equal((await approveMany(post([id(1)], { who: 'a' }), w.env, w.fetcher, NOW)).status, 403);
  assert.match((await approveMany(post([id(1)], { who: 'nobody' }), w.env, w.fetcher, NOW)).headers.get('location')!, /^\/auth\/osm\/login/);
  assert.deepEqual(w.calls, []);
  for (let i = 1; i <= BULK_LIMIT + 1; i++) assert.equal(w.status(i), 'pending');
  // The same photo twice counts once.
  const q = query(await approveMany(post([id(1), id(1)], { lang: 'en' }), w.env, w.fetcher, NOW));
  assert.equal(q.get('lote'), '1');
  assert.equal((w.calls as { path: string }[]).filter((c) => c.path.endsWith('/files')).length, 1);
});

const row = (i: number): QueueRow => ({
  id: id(i), station_id: `EZC-AMD-0000${i}`, station_name: 'Posto', operator: 'EZ', evse_compact: null,
  credit: 'Ana', taken_at: null, exif_lat: null, exif_lon: null, distance_m: 10, created_at: '2026-11-30T10:00:00.000Z',
});

test('the photos filter: the bulk form, a checkbox per line, the outcome', () => {
  const outcome = `lote=3&principais=1&falhou=${id(2)}:panoramax,nope:stale,${id(9)}:weird`;
  const html = photosView('pt', [row(1), row(2)], outcome);
  assert.match(html, /<form id="bulk-approve" class="bulk-bar" method="post" action="\/admin\/aprovar-varias\?v=fotos" hidden>/);
  assert.equal(html.match(/name="photo" value="[^"]+" form="bulk-approve"/g)?.length, 2);
  // public/moderation.js finds each card's box by the photo's id, holds it
  // until the three sizes are checked, and needs its words.
  for (const i of [1, 2]) assert.ok(html.includes(`data-staged="/admin/staging/${id(i)}/" data-photo="${id(i)}"`));
  assert.ok(html.includes('class="bulk-pick" hidden') && html.includes('id="queue-msg"') && html.includes('src="/moderation.js"'));
  assert.ok(html.includes('3 fotos aprovadas. 1 publicada como foto principal.'));
  assert.ok(html.includes('1 foto não foi aprovada: o motivo está no cartão dela'));
  // On the closed line and on the card.
  assert.equal(html.match(/Não aprovada: o Panoramax não respondeu/g)?.length, 2);
  assert.ok(html.includes('<dialog class="bulk-dlg" id="bulk-confirm"'));
  // The single approve and reject forms are as they were.
  assert.equal(html.match(/action="\/admin\/decidir\?v=fotos"/g)?.length, 4);
  // Where public/moderation.js warns about number plates: on each card, and before the bulk approve.
  assert.equal(html.match(/<p data-plates role="status" hidden>/g)?.length, 2);
  assert.equal(html.match(/data-bulk-plates role="status" hidden/g)?.length, 1);
  const words = JSON.parse(html.split('id="queue-msg">')[1].split('</script>')[0]).plates;
  assert.deepEqual(Object.keys(words).sort(), ['bulkFound', 'bulkLooking', 'crop', 'failed', 'found', 'looking', 'mark', 'none']);
  // Among everything else there is no bulk approve.
  assert.ok(!photosView('pt', [row(1)], '', null).includes('bulk-approve'));
  assert.deepEqual([...bulkFailures(`${id(2)}:panoramax,nope:stale,${id(9)}:weird`)], [[id(2), 'panoramax']]);
});

test('bulk: back to the same category; a failure off the page is listed in the notice', async () => {
  const w = await world(1, { galleries: true, failGallery: 1 });
  const res = await approveMany(post([id(1)], { categoria: 'tomada' }), w.env, w.fetcher, NOW);
  assert.match(res.headers.get('location')!, /^\/admin\/fila\?categoria=tomada&lote=0&falhou=/);
  const html = photosView('pt', [row(2)], `lote=0&falhou=${id(1)}:exposed`);
  assert.ok(html.includes(`<li><code>${id(1)}</code>: Não aprovada: a base de dados falhou e o Panoramax`));
});

test('bulk: refuses photos whose sizes were not verified', async () => {
  const w = await world(2, { galleries: true });
  const none = await approveMany(post([id(1), id(2)], { verified: [] }), w.env, w.fetcher, NOW);
  assert.equal(query(none).get('erro'), 'sizes');
  const partial = await approveMany(post([id(1), id(2)], { verified: [id(1)] }), w.env, w.fetcher, NOW);
  assert.equal(query(partial).get('erro'), 'sizes');
  assert.equal(w.status(1), 'pending');
  assert.equal(w.status(2), 'pending');
  assert.equal(w.calls.length, 0);
});

test('approve: a D1 error takes the picture out of the gallery again, unless someone else decided', async () => {
  const single = (w: Awaited<ReturnType<typeof world>>, fetcher = w.fetcher) => decide(new Request(`${SITE}/admin/decidir`, {
    method: 'POST', headers: { origin: SITE, cookie: '__Host-oop_session=m' },
    body: new URLSearchParams({ photo: id(1), action: 'approve', lang: 'pt', sizes_ok: '1' }),
  }), w.env, fetcher, NOW);
  const w = await world(1, { throwOn: id(1), galleries: true });
  assert.equal(query(await single(w)).get('erro'), 'approve_failed');
  assert.deepEqual(callList(w.pano), [
    'POST /api/upload_sets/gal-1/files', 'POST /api/upload_sets/gal-1/complete',
    'GET /api/pictures/pic-1', 'DELETE /api/collections/seq-gal-1/items/pic-1',
  ]);
  assert.equal(w.pano.pictures.size, 0);
  assert.equal(w.status(1), 'pending');
  const x = await world(1, { throwOn: id(1), failBack: true, galleries: true });
  assert.equal(query(await single(x)).get('erro'), 'approve_exposed');
  // Approving it again later finds the picture in the gallery and only writes the row.
  const again = await decide(new Request(`${SITE}/admin/decidir`, {
    method: 'POST', headers: { origin: SITE, cookie: '__Host-oop_session=m' },
    body: new URLSearchParams({ photo: id(1), action: 'approve', lang: 'pt', sizes_ok: '1' }),
  }), { ...x.env, DB: x.db } as unknown as PublishEnv, x.fetcher, NOW);
  assert.equal(query(again).get('ok'), 'main');
  assert.equal(x.pano.pictures.size, 1);
  assert.equal((x.db.sql.prepare('SELECT panoramax_id FROM photos').get() as { panoramax_id: string }).panoramax_id, 'pic-1');
  // Another moderator published it while this write failed (with the same
  // picture, found in the gallery): it stays.
  const y = await world(1, { throwOn: id(1), galleries: true });
  const run = y.env.DB.prepare.bind(y.env.DB);
  (y.env as { DB: unknown }).DB = { ...y.env.DB, prepare(sql: string) {
    if (sql.startsWith(`UPDATE photos SET status = 'published'`)) y.db.sql.exec(`UPDATE photos SET status = 'published' WHERE id = '${id(1)}'`);
    return run(sql);
  } };
  assert.equal(query(await single(y)).get('erro'), 'stale');
  assert.equal(y.pano.pictures.size, 1);
  assert.ok(!y.calls.some((c) => c.method === 'DELETE'));
});
