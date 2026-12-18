import assert from 'node:assert/strict';
import { test } from 'node:test';

import { rekey, aliasesHtml, aliasPath } from '../src/aliases.ts';
import { tokenHash, type AuthEnv } from '../src/auth.ts';
import { publishMissingMains } from '../src/construction.ts';
import { commentUrls } from '../src/comments.ts';
import { feedbackUrls } from '../src/feedback.ts';
import { placeUrls } from '../src/placecache.ts';
import { d1 } from './d1.ts';

function env(actorRole: string | null, oldStatus = 'missing_from_nap', newStatus = 'active', existingAlias = false) {
  const writes: unknown[][] = [];
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first() {
              if (sql.includes('FROM users u') || sql.includes('FROM users WHERE') || sql.includes('users WHERE id')) {
                // currentUser lookup not used; aliases uses currentUser from auth. We bypass by mocking? 
                return null;
              }
              if (sql.includes('FROM stations WHERE id = ?') && sql.includes('status')) {
                // first call old, second new depending on args
                const id = args[0];
                if (id === 'OLD') return oldStatus ? { status: oldStatus } : null;
                if (id === 'NEW') return newStatus ? { status: newStatus } : null;
                return null;
              }
              if (sql.includes('FROM station_aliases WHERE old_id')) {
                return existingAlias ? { new_id: 'X' } : null;
              }
              return null;
            },
            async run() {
              writes.push(args);
              return { meta: { changes: 1 } };
            },
            async all() {
              return { results: [] };
            },
          };
        },
      };
    },
  };
  return { env: { DB: db } as unknown as AuthEnv, writes };
}

// currentUser in auth reads users table; our fake doesn't. Instead test rekey's moderator gate by injecting user? 
// rekey calls currentUser which will throw/fail. This test only checks bad body path? 
test('aliasPath returns paths', () => {
  assert.equal(aliasPath('pt'), '/admin/postos-fora-do-nap');
  assert.equal(aliasPath('en'), '/en/admin/stations-missing');
});

// Two stations missing from the NAP: once A→B exists, B→A would send both
// pages into a 301 loop, and B→C must not leave A two hops from C.
test('rekey refuses a new station that is already an alias', async () => {
  const SITE = 'https://olhaoposto.ocarroeletrico.com';
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, code, name, lat, lon, source, status, updated_at) VALUES
      ('EZC-AMD-00001', 'AMD-00001', 'A', 38.7, -9.1, 'nap', 'missing_from_nap', 'x'),
      ('EZC-AMD-00002', 'AMD-00002', 'B', 38.7, -9.1, 'nap', 'missing_from_nap', 'x'),
      ('EZC-AMD-00003', 'AMD-00003', 'C', 38.7, -9.1, 'nap', 'active', 'x');
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('mod', 1, 'Mo', 'moderator', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('${await tokenHash('t')}', 'mod', 'x', '2999-01-01');
  `);
  const purges: string[][] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    if (url.includes('/purge_cache')) purges.push(JSON.parse(String(init!.body)).files);
    return new Response('{}');
  };
  const post = (old: string, nw: string) => rekey(new Request(`${SITE}/admin/rekey`, {
    method: 'POST', headers: { origin: SITE, cookie: '__Host-oop_session=t' },
    body: new URLSearchParams({ old, new: nw, lang: 'pt' }),
  }), { DB: db, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 'c' } as never, new Date('2026-11-29T12:00:00Z'), fetcher);
  assert.match((await post('EZC-AMD-00001', 'EZC-AMD-00002')).headers.get('location') ?? '', /ok=1/);
  // Both stations' cached JSON and moved photos/exports are purged.
  assert.deepEqual(purges, [[...placeUrls({ stations: ['EZC-AMD-00001', 'EZC-AMD-00002'] }),
    ...commentUrls({ kind: 'station', id: 'EZC-AMD-00001' }, { kind: 'station', id: 'EZC-AMD-00002' }), ...feedbackUrls('EZC-AMD-00001', 'EZC-AMD-00002')]]);
  assert.match((await post('EZC-AMD-00002', 'EZC-AMD-00001')).headers.get('location') ?? '', /erro=chain/);
  assert.equal(purges.length, 1);   // a refusal purges nothing
  // B can still move on to C: A follows it, so every alias stays one hop.
  assert.match((await post('EZC-AMD-00002', 'EZC-AMD-00003')).headers.get('location') ?? '', /ok=1/);
  assert.deepEqual(db.sql.prepare('SELECT old_id, new_id FROM station_aliases ORDER BY old_id').all().map((r) => [r.old_id, r.new_id]),
    [['EZC-AMD-00001', 'EZC-AMD-00003'], ['EZC-AMD-00002', 'EZC-AMD-00003']]);
});

test('rekey on missing_from_nap station moves photos/comments and cron publishes merged main', async () => {
  const SITE = 'https://olhaoposto.ocarroeletrico.com';
  const db = d1();
  const P = '11111111-1111-1111-1111-111111111111';
  const seg = (m: number, p: number[]) => [0xff, m, (p.length + 2) >> 8, (p.length + 2) & 0xff, ...p];
  const jpeg = (width: number, height: number) => Uint8Array.from([
    0xff, 0xd8,
    ...seg(0xe0, [74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...seg(0xdb, new Array(65).fill(1)),
    ...seg(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]),
    0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, 0x34, 0xff, 0xd9,
  ]);
  db.sql.exec(`
    INSERT INTO stations (id, code, name, lat, lon, source, status, updated_at) VALUES
      ('OLD-1', 'OLD-1', 'Old', 38.7, -9.1, 'nap', 'missing_from_nap', 'x'),
      ('NEW-1', 'NEW-1', 'New', 38.7, -9.1, 'nap', 'active', 'x');
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('mod', 1, 'Mo', 'moderator', 'x', 'x'), ('ana', 2, 'Ana', 'trusted', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('${await tokenHash('t')}', 'mod', 'x', '2999-01-01');
    INSERT INTO photos (id, station_id, panoramax_set, panoramax_id, credit, uploader_id, approved_by, status, approved_at, created_at) VALUES
      ('${P}', 'OLD-1', 's1', 'pic-1', 'Ana', 'ana', 'ana', 'published', '2026-01-01', '2026-01-01');
    INSERT INTO comments (id, station_id, user_id, body, status, created_at) VALUES
      ('c1', 'OLD-1', 'ana', 'Moved comment', 'published', '2026-01-01');
    INSERT INTO evses (station_id, point_id, evse_id, evse_compact, dc, updated_at) VALUES
      ('OLD-1', 'p1', 'PT*OLD*E*1', 'PTOLDE1', 0, 'x'), ('OLD-1', 'p2', 'PT*OLD*E*2', 'PTOLDE2', 0, 'x'),
      ('NEW-1', 'p1', 'PT*OLD*E*1', 'PTOLDE1', 0, 'x');
    INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at) VALUES
      ('OLD-1', 'OLD-1', '${P}', 'x', 'x'), ('PTOLDE1', 'OLD-1', '${P}', 'x', 'x'), ('PTOLDE2', 'OLD-1', '${P}', 'x', 'x');
  `);
  const r2 = new Set<string>();
  const fetcher = async (url: string) => (String(url).endsWith('/hd.jpg') ? new Response(jpeg(2048, 1536)) : new Response('{}'));
  const env = {
    DB: db, PANORAMAX_TOKEN: 'token', PANORAMAX_URL: 'https://pano.test',
    CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 'c',
    PICTURES: { async put(k: string) { r2.add(k); }, async delete() {} },
    STAGING: { async get() { const b = jpeg(1024, 768); return { arrayBuffer: async () => b.buffer }; } },
  };
  const res = await rekey(new Request(`${SITE}/admin/rekey`, {
    method: 'POST', headers: { origin: SITE, cookie: '__Host-oop_session=t' },
    body: new URLSearchParams({ old: 'OLD-1', new: 'NEW-1', lang: 'pt' }),
  }), env as never, new Date('2026-12-02T12:00:00Z'), fetcher);
  assert.match(res.headers.get('location') ?? '', /ok=1/);
  const photo = db.sql.prepare('SELECT station_id, site_tag_old FROM photos WHERE id = ?').get(P) as { station_id: string; site_tag_old: string | null };
  assert.deepEqual({ ...photo }, { station_id: 'NEW-1', site_tag_old: 'OLD-1' });
  const comment = db.sql.prepare('SELECT station_id FROM comments WHERE id = ?').get('c1') as { station_id: string };
  assert.equal(comment.station_id, 'NEW-1');
  // The socket the new station keeps under the same code takes its main along;
  // the old station's own target and its other socket stay where they are.
  assert.deepEqual(db.sql.prepare('SELECT target, station_id FROM selections ORDER BY target').all().map((r) => [r.target, r.station_id]),
    [['OLD-1', 'OLD-1'], ['PTOLDE1', 'NEW-1'], ['PTOLDE2', 'OLD-1']]);
  assert.deepEqual(await publishMissingMains(env as never, fetcher, new Date('2026-12-02T12:01:00Z')), ['NEW-1']);
  assert.equal(r2.has('NEW-1.jpg'), true);
});

// Two opposite re-keys sent together pass the reads; the batch checks again.
test('rekey: an alias created between the checks and the batch rolls the whole re-key back', async () => {
  const SITE = 'https://olhaoposto.ocarroeletrico.com';
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, code, name, lat, lon, source, status, updated_at) VALUES
      ('EZC-AMD-00001', 'AMD-00001', 'A', 38.7, -9.1, 'nap', 'missing_from_nap', 'x'),
      ('EZC-AMD-00002', 'AMD-00002', 'B', 38.7, -9.1, 'nap', 'missing_from_nap', 'x');
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('mod', 1, 'Mo', 'moderator', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('${await tokenHash('t')}', 'mod', 'x', '2999-01-01');
    INSERT INTO comments (id, station_id, user_id, body, created_at) VALUES ('c1', 'EZC-AMD-00002', 'mod', 'hi', 'x');
  `);
  // The other moderator's B→A lands just before this A→B batch runs.
  const DB = new Proxy(db, {
    get(target, key) {
      if (key === 'batch') {
        return (stmts: unknown[]) => {
          target.sql.exec(`INSERT INTO station_aliases (old_id, new_id, created_at) VALUES ('EZC-AMD-00002', 'EZC-AMD-00001', 'x')`);
          return (target as never as { batch(s: unknown[]): unknown }).batch(stmts);
        };
      }
      const v = Reflect.get(target, key);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  const res = await rekey(new Request(`${SITE}/admin/rekey`, {
    method: 'POST', headers: { origin: SITE, cookie: '__Host-oop_session=t' },
    body: new URLSearchParams({ old: 'EZC-AMD-00001', new: 'EZC-AMD-00002', lang: 'pt' }),
  }), { DB, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 'c' } as never, new Date('2026-11-29T12:00:00Z'), async () => new Response('{}'));
  assert.match(res.headers.get('location') ?? '', /erro=stale/);
  assert.deepEqual(db.sql.prepare('SELECT old_id, new_id FROM station_aliases').all().map((r) => [r.old_id, r.new_id]),
    [['EZC-AMD-00002', 'EZC-AMD-00001']]);
  assert.equal(db.sql.prepare(`SELECT station_id FROM comments WHERE id = 'c1'`).get()!.station_id, 'EZC-AMD-00002');
});
