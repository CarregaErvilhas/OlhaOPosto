import assert from 'node:assert/strict';
import { test } from 'node:test';

import { rekey, aliasesHtml, aliasPath } from '../src/aliases.ts';
import { tokenHash, type AuthEnv } from '../src/auth.ts';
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
  // Both stations' cached JSON goes at once, so the old one answers 301 now.
  // No photo moved: the export stays (src/placecache.ts).
  const memo = (k: string) => `${SITE}/__memo/${encodeURIComponent(k)}`;
  assert.deepEqual(purges, [[memo('station/EZC-AMD-00001'), memo('station/EZC-AMD-00002')]]);
  assert.match((await post('EZC-AMD-00002', 'EZC-AMD-00001')).headers.get('location') ?? '', /erro=chain/);
  assert.equal(purges.length, 1);   // a refusal purges nothing
  // B can still move on to C: A follows it, so every alias stays one hop.
  assert.match((await post('EZC-AMD-00002', 'EZC-AMD-00003')).headers.get('location') ?? '', /ok=1/);
  assert.deepEqual(db.sql.prepare('SELECT old_id, new_id FROM station_aliases ORDER BY old_id').all().map((r) => [r.old_id, r.new_id]),
    [['EZC-AMD-00001', 'EZC-AMD-00003'], ['EZC-AMD-00002', 'EZC-AMD-00003']]);
});
