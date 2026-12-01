// Bulk approve in the queue (src/moderation.ts, approveMany), on the real SQL.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { tokenHash } from '../src/auth.ts';
import { BULK_LIMIT, approveMany, bulkFailures, decide, queuePage, type QueueRow } from '../src/moderation.ts';
import type { PublishEnv } from '../src/publish.ts';
import { d1 } from './d1.ts';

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
// the worst case, where every approval also publishes two main photos.
async function world(n: number, opts: { failSet?: string; throwOn?: string; failBack?: boolean; hd?: number } = {}) {
  const db = d1();
  const rows: string[] = [];
  for (let i = 1; i <= n; i++) {
    const st = `EZC-AMD-${String(i).padStart(5, '0')}`;
    const ev = `PTEZCEAMD${String(i).padStart(5, '0')}1`;
    rows.push(`
      INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, updated_at) VALUES ('${st}', 'AMD-${i}', 'EZC3', 'EZ', 'Posto ${i}', 38.5, -9.25, 'active', 'x');
      INSERT INTO evses (station_id, point_id, evse_id, evse_compact, dc, updated_at) VALUES ('${st}', 'AMD-${i}-1', 'PT*EZC*E*AMD*${i}*1', '${ev}', 0, 'x');
      INSERT INTO photos (id, station_id, evse_compact, panoramax_set, panoramax_id, credit, uploader_id, status, created_at)
        VALUES ('${id(i)}', '${st}', '${ev}', 'set-${i}', 'pic-${i}', 'Ana', 'ana', 'pending', '2026-11-30T10:00:0${i % 10}Z');`);
  }
  db.sql.exec(`
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('mod', 1, 'Mo', 'moderator', 'x', 'x'), ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES
      ('${await tokenHash('m')}', 'mod', 'x', '2999-01-01'), ('${await tokenHash('a')}', 'ana', 'x', '2999-01-01');
    ${rows.join('\n')}`);
  const staging = new Map<string, Uint8Array>();
  for (let i = 1; i <= n; i++) {
    staging.set(`${id(i)}/main.jpg`, jpeg(1024, 768));
    staging.set(`${id(i)}/thumb.jpg`, jpeg(400, 300));
  }
  const r2 = new Set<string>();
  const calls: { method: string; url: string; body?: string }[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', url, body: init?.body as string | undefined });
    if (opts.failSet && url.endsWith(`/upload_sets/${opts.failSet}`)) return new Response('no', { status: 500 });
    if (opts.failBack && String(init?.body).includes('owner-only')) return new Response('no', { status: 500 });
    if (url.endsWith('/hd.jpg')) return opts.hd ? new Response('no', { status: opts.hd }) : new Response(jpeg(2048, 1536));
    return new Response('{}');
  };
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
            if (sql.startsWith(`UPDATE photos SET status = 'published'`) && args[2] === opts.throwOn) throw new Error('D1_ERROR: limit');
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
    PICTURES: {
      async put(k: string) { r2.add(k); },
      async delete(keys: string[]) { for (const k of keys) r2.delete(k); },
    },
    STAGING: {
      async get(k: string) { const b = staging.get(k); return b ? { arrayBuffer: async () => b.buffer } : null; },
      async delete() {},
    },
  } as unknown as PublishEnv;
  const status = (i: number) => (db.sql.prepare('SELECT status FROM photos WHERE id = ?').get(id(i)) as { status: string }).status;
  return { db, env, calls, fetcher, r2, status };
}

const post = (ids: string[], o: { who?: string; origin?: string; lang?: string; categoria?: string } = {}) => {
  const body = new URLSearchParams({ lang: o.lang ?? 'pt' });
  if (o.categoria) body.set('categoria', o.categoria);
  for (const x of ids) body.append('photo', x);
  return new Request(`${SITE}/admin/aprovar-varias`, {
    method: 'POST', headers: { origin: o.origin ?? SITE, cookie: `__Host-oop_session=${o.who ?? 'm'}` }, body,
  });
};
const query = (res: Response) => new URL(res.headers.get('location')!, SITE).searchParams;

test(`bulk: ${BULK_LIMIT} photos, worst case, at most 3 external requests each`, async () => {
  const w = await world(BULK_LIMIT);
  const ids = Array.from({ length: BULK_LIMIT }, (_, i) => id(i + 1));
  const res = await approveMany(post(ids), w.env, w.fetcher, NOW);
  assert.equal(res.status, 303);
  const q = query(res);
  assert.equal(q.get('lote'), String(BULK_LIMIT));
  assert.equal(q.get('principais'), String(BULK_LIMIT));
  assert.equal(q.get('falhou'), null);
  for (let i = 1; i <= BULK_LIMIT; i++) assert.equal(w.status(i), 'published');
  // PATCH of the set, the 2048 px copy, the purge: 3 per photo, 30 of the 50.
  assert.equal(w.calls.length, 3 * BULK_LIMIT);
  assert.ok(w.calls.length <= 50);
  assert.deepEqual(w.calls.slice(0, 3).map((c) => c.method), ['PATCH', 'GET', 'POST']);
  // Socket and station both get their main photo, in three sizes.
  assert.equal(w.r2.size, BULK_LIMIT * 2 * 3);
  const points = w.db.sql.prepare(`SELECT COUNT(*) AS n FROM points WHERE user_id = 'ana'`).get() as { n: number };
  assert.ok(points.n >= BULK_LIMIT);
  const by = w.db.sql.prepare(`SELECT DISTINCT approved_by AS b FROM photos`).all() as { b: string }[];
  assert.deepEqual(by.map((r) => r.b), ['mod']);
});

test('bulk: a photo Panoramax refuses stays pending, the others are approved', async () => {
  const w = await world(3, { failSet: 'set-2' });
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
  assert.ok(!w.calls.some((c) => c.url.endsWith('/set-1')));
});

test('bulk: a D1 error stops the loop; the rest are not tried', async () => {
  const w = await world(3, { throwOn: id(2) });
  const q = query(await approveMany(post([id(1), id(2), id(3)]), w.env, w.fetcher, NOW));
  assert.equal(q.get('lote'), '1');
  assert.equal(q.get('falhou'), `${id(2)}:failed,${id(3)}:skipped`);
  assert.deepEqual([w.status(1), w.status(2), w.status(3)], ['published', 'pending', 'pending']);
  assert.ok(!w.calls.some((c) => c.url.endsWith('/set-3')));
  // The set of the photo that hit the error goes back to owner-only.
  assert.deepEqual(w.calls.filter((c) => c.url.endsWith('/set-2')).map((c) => [c.method, c.body]),
    [['PATCH', '{"visibility":"anyone"}'], ['PATCH', '{"visibility":"owner-only"}']]);
  // Panoramax refusing that too: reported as maybe public.
  const x = await world(1, { throwOn: id(1), failBack: true });
  assert.equal(query(await approveMany(post([id(1)]), x.env, x.fetcher, NOW)).get('falhou'), `${id(1)}:exposed`);
  assert.equal(x.status(1), 'pending');
});

test('bulk: approved, but the main-photo copy failed', async () => {
  const w = await world(2, { hd: 500 });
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
  assert.equal((w.calls as { method: string }[]).filter((c) => c.method === 'PATCH').length, 1);
});

const row = (i: number): QueueRow => ({
  id: id(i), station_id: `EZC-AMD-0000${i}`, station_name: 'Posto', operator: 'EZ', evse_compact: null,
  credit: 'Ana', taken_at: null, exif_lat: null, exif_lon: null, distance_m: 10, created_at: '2026-11-30T10:00:00.000Z',
});

test('queuePage: the bulk form, a checkbox per card, the outcome', () => {
  const html = queuePage('pt', [row(1), row(2)], {
    bulk: { approved: 3, mains: 1, unpublished: 0, failed: bulkFailures(`${id(2)}:panoramax,nope:stale,${id(9)}:weird`) },
  });
  assert.match(html, /<form id="bulk-approve" class="bulk-bar" method="post" action="\/admin\/aprovar-varias" hidden>/);
  assert.equal(html.match(/name="photo" value="[^"]+" form="bulk-approve"/g)?.length, 2);
  assert.ok(html.includes('3 fotos aprovadas. 1 publicada como foto principal.'));
  assert.ok(html.includes('1 foto não foi aprovada: o motivo está no cartão dela'));
  assert.equal(html.match(/Não aprovada: o Panoramax não respondeu/g)?.length, 1);
  assert.ok(html.includes('<dialog class="bulk-dlg" id="bulk-confirm"'));
  // The single approve and reject forms are as they were.
  assert.equal(html.match(/action="\/admin\/decidir"/g)?.length, 4);
  assert.deepEqual([...bulkFailures(`${id(2)}:panoramax,nope:stale,${id(9)}:weird`)], [[id(2), 'panoramax']]);
});

test('bulk: back to the same category; a failure off the page is listed in the notice', async () => {
  const w = await world(1, { failSet: 'set-1' });
  const res = await approveMany(post([id(1)], { categoria: 'tomada' }), w.env, w.fetcher, NOW);
  assert.match(res.headers.get('location')!, /^\/admin\/fila\?categoria=tomada&lote=0&falhou=/);
  const html = queuePage('pt', [row(2)], { bulk: { approved: 0, mains: 0, unpublished: 0, failed: bulkFailures(`${id(1)}:exposed`) } });
  assert.ok(html.includes(`<li><code>${id(1)}</code>: Não aprovada: a base de dados falhou e o Panoramax`));
});

test('approve: a D1 error after the PATCH puts the set back, unless someone else decided', async () => {
  const single = (w: Awaited<ReturnType<typeof world>>) => decide(new Request(`${SITE}/admin/decidir`, {
    method: 'POST', headers: { origin: SITE, cookie: '__Host-oop_session=m' },
    body: new URLSearchParams({ photo: id(1), action: 'approve', lang: 'pt' }),
  }), w.env, w.fetcher, NOW);
  const w = await world(1, { throwOn: id(1) });
  assert.equal(query(await single(w)).get('erro'), 'approve_failed');
  assert.deepEqual(w.calls.map((c) => c.body), ['{"visibility":"anyone"}', '{"visibility":"owner-only"}']);
  assert.equal(w.status(1), 'pending');
  const x = await world(1, { throwOn: id(1), failBack: true });
  assert.equal(query(await single(x)).get('erro'), 'approve_exposed');
  // Another moderator published it while this write failed: their set stays public.
  const y = await world(1, { throwOn: id(1) });
  const run = y.env.DB.prepare.bind(y.env.DB);
  (y.env as { DB: unknown }).DB = { ...y.env.DB, prepare(sql: string) {
    if (sql.startsWith(`UPDATE photos SET status = 'published'`)) y.db.sql.exec(`UPDATE photos SET status = 'published' WHERE id = '${id(1)}'`);
    return run(sql);
  } };
  assert.equal(query(await single(y)).get('erro'), 'stale');
  assert.deepEqual(y.calls.map((c) => c.body), ['{"visibility":"anyone"}']);
  // Another moderator's approval commits between the re-read and the
  // restore: the read after the restore sees it, and the set goes public again.
  const z = await world(1, { throwOn: id(1) });
  const fz = z.fetcher;
  const late = async (url: string, init?: RequestInit) => {
    if (String(init?.body).includes('owner-only')) z.db.sql.exec(`UPDATE photos SET status = 'published' WHERE id = '${id(1)}'`);
    return fz(url, init);
  };
  const res = await decide(new Request(`${SITE}/admin/decidir`, {
    method: 'POST', headers: { origin: SITE, cookie: '__Host-oop_session=m' },
    body: new URLSearchParams({ photo: id(1), action: 'approve', lang: 'pt' }),
  }), z.env, late, NOW);
  assert.equal(query(res).get('erro'), 'stale');
  assert.deepEqual(z.calls.map((c) => c.body), ['{"visibility":"anyone"}', '{"visibility":"owner-only"}', '{"visibility":"anyone"}']);
});
