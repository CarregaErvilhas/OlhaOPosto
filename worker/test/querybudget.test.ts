// D1 Free quota guardrails: verifies that hot-path, admin and cron queries use
// their indexes on a production-shaped DB, that the guardrail in querybudget.ts
// rejects regressions, and that R2 / memo caching avoids repeated D1 scans.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';

import worker from '../src/index.ts';
import { SESSION_COOKIE, tokenHash } from '../src/auth.ts';
import { filterStations, findEvse, recentPhotoStations, socketsWithoutPhoto } from '../src/data.ts';
import { relocatePhotos } from '../src/relocate.ts';
import { FACETS_KEY, writeSites } from '../src/sites.ts';
import { noPhotoData } from '../src/nophoto.ts';
import { alertsJson } from '../src/alerts.ts';
import { DECISIONS_SQL } from '../src/decisions.ts';
import { inboxHtml, inboxTotal } from '../src/inbox.ts';
import { missingStationsWithPhotos } from '../src/aliases.ts';
import { awardApproval } from '../src/points.ts';
import { lostTargets, missingTargets } from '../src/mains.ts';
import { flaggedPhotos } from '../src/flags.ts';
import { nearLocations, searchLocations } from '../src/locations.ts';
import { redrawnLocations } from '../src/locationaliases.ts';
import { sweepStaging } from '../src/photos.ts';
import { stationFeedback } from '../src/feedback.ts';
import {
  ALLOWED_SCANS, aliasMap, buildAnalyzedDb, checkQueryPlan, explainPlan, plannerDb,
} from './querybudget.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const SRC_DIR = join(import.meta.dirname, '..', 'src');

// Wraps a pre-seeded DatabaseSync with the Worker's D1 interface while recording
// every SQL statement executed and its EXPLAIN QUERY PLAN.
function tracedDb(sql: DatabaseSync) {
  const ran: { query: string; plan: string[]; fullscanStep?: number; vmStep?: number }[] = [];
  const prepare = (query: string) => {
    let args: unknown[] = [];
    const record = (st: ReturnType<DatabaseSync['prepare']>) => {
      const plan = explainPlan(query).map((r) => r.detail);
      const statFn = (st as unknown as { stat?: (name: string) => number }).stat;
      const entry: (typeof ran)[number] = { query, plan };
      if (typeof statFn === 'function') {
        entry.fullscanStep = statFn.call(st, 'fullscanStep');
        entry.vmStep = statFn.call(st, 'vmStep');
      }
      ran.push(entry);
    };
    const s = {
      bind(...a: unknown[]) { args = a; return s; },
      async first<T>() {
        const st = sql.prepare(query);
        const out = (st.get(...(args as never[])) ?? null) as T | null;
        record(st);
        return out;
      },
      async all<T>() {
        const st = sql.prepare(query);
        const results = st.all(...(args as never[])) as T[];
        record(st);
        return { results };
      },
      async run() {
        const st = sql.prepare(query);
        const r = st.run(...(args as never[]));
        record(st);
        return { meta: { changes: Number(r.changes) } };
      },
      step() {
        const st = sql.prepare(query);
        if (st.columns().length) {
          const results = st.all(...(args as never[]));
          record(st);
          return { results, meta: { changes: 0 } };
        }
        const r = st.run(...(args as never[]));
        record(st);
        return { results: [], meta: { changes: Number(r.changes) } };
      },
    };
    return s;
  };
  return {
    sql,
    ran,
    prepare,
    async batch(stmts: { step(): unknown }[]) {
      sql.exec('BEGIN');
      try {
        const out = stmts.map((s) => s.step());
        sql.exec('COMMIT');
        return out;
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    },
  };
}

function fakeR2() {
  const objects = new Map<string, { body: string; etag: string; customMetadata?: Record<string, string> }>();
  let n = 0;
  return {
    objects,
    async head(key: string) {
      const o = objects.get(key);
      return o ? { httpEtag: o.etag, customMetadata: o.customMetadata } : null;
    },
    async get(key: string) {
      const o = objects.get(key);
      return o ? { httpEtag: o.etag, text: async () => o.body } : null;
    },
    async put(key: string, body: string, options?: { customMetadata?: Record<string, string> }) {
      const etag = `"v${++n}"`;
      objects.set(key, { body, etag, customMetadata: options?.customMetadata });
      return { httpEtag: etag };
    },
  };
}

test('guardrail: rejects unindexed scans, correlated subquery scans and automatic indexes', () => {
  // Unindexed full table scan on photos (e.g. missing panoramax_id predicate).
  assert.ok(
    checkQueryPlan(`SELECT id FROM photos WHERE credit = ?`).some((v) => v.includes('unapproved full scan of table "photos"')),
  );
  // Correlated subquery doing a full scan (the exact O(N*M) bug class from uploads.ts).
  assert.ok(
    checkQueryPlan(
      `SELECT p.id, EXISTS (SELECT 1 FROM selections sel WHERE sel.chosen_by = p.uploader_id) AS x
         FROM photos p WHERE p.uploader_id = ? LIMIT 20`,
    ).some((v) => v.includes('correlated subquery scans table "selections"') || v.includes('ephemeral automatic index')),
  );
  // More terms in one UNION than D1 takes; nested ones count on their own.
  const six = Array.from({ length: 6 }, (_, i) => `SELECT ${i}`);
  assert.match(checkQueryPlan(six.join(' UNION ALL ')).join(), /6 terms/);
  assert.deepEqual(checkQueryPlan(`SELECT * FROM (${six.slice(0, 4).join(' UNION ALL ')}) UNION ALL SELECT * FROM (${six.slice(3).join(' UNION ALL ')})`), []);
  // Clean indexed query passes with zero violations.
  assert.deepEqual(
    checkQueryPlan(
      `SELECT 1 FROM selections WHERE photo_id = ?`,
    ),
    [],
  );
});

test('missingStationsWithPhotos: two trips to D1 however many stations from OSM have photos', async () => {
  const { db } = buildAnalyzedDb();
  const traced = tracedDb(db);
  let trips = 0;
  const env = {
    DB: {
      prepare(query: string) {
        const s = traced.prepare(query);
        const all = s.all;
        s.all = async <T>() => { trips++; return all<T>(); };
        return s;
      },
      batch(list: never[]) { trips++; return traced.batch(list); },
    },
  } as never;
  const photo = db.prepare(
    `INSERT INTO photos (id, origin, station_id, uploader_id, status, created_at, kind)
     VALUES (?, 'olhaoposto', ?, 'u-0', 'published', '2026-12-06T00:00:00Z', 'photo')`,
  );
  // Each one is matched by element, by code or by distance, in turn.
  const match = db.prepare('UPDATE stations SET osm_ref = ?, osm_stalls = ?, codes = ?, lat = ?, lon = ? WHERE id = ?');
  const want: [string, string][] = [];
  for (const total of [3, 90]) {
    for (let i = want.length; i < total; i++) {
      const id = `OSM-w${1850 + i}`;
      const nap = db.prepare('SELECT id, code, osm_ref, lat, lon FROM stations WHERE id = ?')
        .get(`EDP-LSB-${String(i).padStart(5, '0')}`) as { id: string; code: string; osm_ref: string; lat: number; lon: number };
      const near = i % 3 === 2;
      match.run(`way/${i}`, i % 3 === 0 ? nap.osm_ref : null, i % 3 === 1 ? nap.code : null, near ? nap.lat + 0.0001 : 41, near ? nap.lon : -8, id);
      photo.run(`osm-photo-${i}`, id);
      want.push([id, nap.id]);
    }
    trips = 0;
    traced.ran.length = 0;
    const rows = await missingStationsWithPhotos(env);
    assert.deepEqual(rows.map((r) => [r.id, r.suggest]), want);
    assert.equal(trips, 2);
    assert.equal(traced.ran.length, 4);
    const plans = traced.ran.map((r) => r.plan.join('\n'));
    for (const [i, index] of ['stations_alert_candidates', 'stations_osm_ref', 'stations_code', 'stations_lat_lon'].entries()) {
      assert.ok(plans[i].includes(index), plans[i]);
    }
    for (const r of traced.ran) assert.deepEqual(checkQueryPlan(r.query), [], r.plan.join('\n'));
  }
});

test('hot-path and admin queries use their indexes on a 2,000-station analyzed DB', async () => {
  const { db } = buildAnalyzedDb();
  const traced = tracedDb(db);
  const env = { DB: traced } as never;

  // 1. recentPhotoStations: uses photos_recent + photos_station, never scans photos.
  traced.ran.length = 0;
  const recent = await recentPhotoStations(env);
  assert.equal(recent.length, 3);
  assert.ok(traced.ran[0].plan.some((d) => d.includes('photos_recent')), traced.ran[0].plan.join('\n'));
  for (const r of traced.ran) {
    assert.deepEqual(checkQueryPlan(r.query), [], r.plan.join('\n'));
    if (r.fullscanStep !== undefined) assert.equal(r.fullscanStep, 0, r.query);
  }

  // 2. missingStationsWithPhotos: uses stations_alert_candidates partial index.
  traced.ran.length = 0;
  await missingStationsWithPhotos(env);
  assert.ok(
    traced.ran[0].plan.some((d) => d.includes('stations_alert_candidates')),
    traced.ran[0].plan.join('\n'),
  );
  for (const r of traced.ran) assert.deepEqual(checkQueryPlan(r.query), [], r.plan.join('\n'));

  // 3. The bell's total is the whole of «Por tratar»: every list by an index.
  traced.ran.length = 0;
  assert.ok((await inboxTotal(env, SITE, new Date('2026-12-06T00:00:00Z'), async () => Response.json({ reports: [] }))).total > 0);
  assert.ok(traced.ran.length >= 9);
  assert.ok(!traced.ran.some((r) => r.query.includes('FROM evses')), 'counting reads no sockets');
  for (const r of traced.ran) assert.deepEqual(checkQueryPlan(r.query), [], `${r.query}\n${r.plan.join('\n')}`);

  // 4. awardApproval / recentOnTarget: drives from photos_station -> points_photo (not points_user).
  traced.ran.length = 0;
  db.prepare(
    `INSERT INTO photos (id, origin, station_id, uploader_id, status, approved_at, created_at, kind)
     VALUES ('00000000-0000-4000-8000-999999999999', 'olhaoposto', 'EDP-LSB-00001', 'u-0', 'published', '2026-12-06T00:00:00Z', '2026-12-06T00:00:00Z', 'photo')`,
  ).run();
  await awardApproval(traced as never, '00000000-0000-4000-8000-999999999999', new Date('2026-12-06T00:00:00Z'));
  const recentCheck = traced.ran.find((r) => r.query.includes('SELECT 1 AS hit'))!;
  assert.ok(recentCheck.plan.some((d) => d.includes('photos_station')), recentCheck.plan.join('\n'));
  assert.ok(recentCheck.plan.some((d) => d.includes('points_photo')), recentCheck.plan.join('\n'));
  assert.equal(recentCheck.plan.some((d) => d.includes('points_user')), false, recentCheck.plan.join('\n'));
  if (recentCheck.fullscanStep !== undefined) assert.equal(recentCheck.fullscanStep, 0);

  // 5. filterStations by municipality & opc: uses stations_municipality / stations_opc.
  traced.ran.length = 0;
  await filterStations(env, { municipality: 'Mun7', hasPhoto: false }, 50);
  assert.ok(traced.ran[0].plan.some((d) => d.includes('stations_municipality')), traced.ran[0].plan.join('\n'));
  if (traced.ran[0].fullscanStep !== undefined) assert.equal(traced.ran[0].fullscanStep, 0);

  traced.ran.length = 0;
  await filterStations(env, { opc: 'OPC5', hasPhoto: false }, 50);
  assert.ok(traced.ran[0].plan.some((d) => d.includes('stations_opc')), traced.ran[0].plan.join('\n'));
  if (traced.ran[0].fullscanStep !== undefined) assert.equal(traced.ran[0].fullscanStep, 0);

  // 6. socketsWithoutPhoto deep cursor + filtered: seeks PK / stations_municipality, never scans evses.
  traced.ran.length = 0;
  await socketsWithoutPhoto(env, {}, 20, 'EDP-LSB-01500|P1');
  // Older SQLite (Node 24) prints the range on station_id only, newer on the pair.
  assert.ok(traced.ran[0].plan.some((d) => /PRIMARY KEY \(\(?station_id(?:,point_id\))?>/.test(d)), traced.ran[0].plan.join('\n'));
  assert.ok(traced.ran[0].plan.some((d) => d.includes('sqlite_autoindex_selections_1')), traced.ran[0].plan.join('\n'));
  if (traced.ran[0].fullscanStep !== undefined) assert.equal(traced.ran[0].fullscanStep, 0);

  traced.ran.length = 0;
  await socketsWithoutPhoto(env, { municipality: 'Mun7' }, 20, '');
  assert.ok(traced.ran[0].plan.some((d) => d.includes('stations_municipality')), traced.ran[0].plan.join('\n'));
  if (traced.ran[0].fullscanStep !== undefined) assert.equal(traced.ran[0].fullscanStep, 0);

  // 7. lostTargets, missingTargets, flaggedPhotos, redrawnLocations: zero disallowed scans.
  traced.ran.length = 0;
  await lostTargets(env);
  await missingTargets(env, new Date('2026-12-06T00:00:00Z'));
  await flaggedPhotos(env);
  await redrawnLocations(env);
  for (const r of traced.ran) assert.deepEqual(checkQueryPlan(r.query), [], `${r.query}\n${r.plan.join('\n')}`);

  // 8. sweepStaging (6-hour cron): seeks photos_status_created, never scans photos.
  traced.ran.length = 0;
  await sweepStaging({ DB: traced, STAGING: { put: async () => {}, delete: async () => {} } } as never, new Date('2026-12-06T00:00:00Z'));
  const sweep = traced.ran.find((r) => r.query.includes('FROM photos'))!;
  assert.ok(sweep.plan.some((d) => d.includes('photos_status_created')), sweep.plan.join('\n'));
  for (const r of traced.ran) assert.deepEqual(checkQueryPlan(r.query), [], `${r.query}\n${r.plan.join('\n')}`);

  // 9. «Por tratar», every filter: each list by its index, and only the main
  // photo filter reads the photos of the last 90 days (missingTargets).
  const modTok = 'mod-manual-queue-tok';
  db.prepare(`UPDATE users SET role = 'moderator' WHERE id = 'u-0'`).run();
  db.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, 'u-0', '2026-12-01T00:00:00Z', '2099-01-01T00:00:00Z')`)
    .run(await tokenHash(modTok));
  db.prepare(`INSERT INTO stations (id, name, codes, lat, lon, source, status, added_by, added_at, updated_at)
    VALUES ('MAN-QB00000001', 'Manual QB', 'LSB-00001', 38.7, -9.1, 'manual', 'active', 'u-0', '2026-12-06T00:00:00Z', '2026-12-06T00:00:00Z')`).run();
  for (const q of ['', '?tipo=remocoes', '?tipo=fotos', '?tipo=comentarios', '?tipo=principal', '?tipo=postos', '?tipo=postos&erro=local&juntar=MAN-QB00000001&local=EST-w1']) {
    traced.ran.length = 0;
    const view = await inboxHtml('pt', new Request(`${SITE}/admin/fila${q}`, { headers: { cookie: `${SESSION_COOKIE}=${modTok}` } }), env, {},
      async () => Response.json({ reports: [] }), new Date('2026-12-06T00:00:00Z'));
    assert.equal(view.status, 200);
    const mqList = traced.ran.find((r) => r.query.includes(`s.source = 'manual' AND s.status = 'active' AND s.reviewed_at IS NULL`))!;
    assert.ok(mqList.plan.some((d) => d.includes('stations_manual_pending')), mqList.plan.join('\n'));
    assert.equal(traced.ran.some((r) => r.query.includes('photos_approved_at')), q === '?tipo=principal', q);
    for (const r of traced.ran) assert.deepEqual(checkQueryPlan(r.query), [], `${r.query}\n${r.plan.join('\n')}`);
  }

  // The decisions history: the newest rows of each table, never a scan.
  assert.deepEqual(checkQueryPlan(DECISIONS_SQL), []);
  const history = explainPlan(DECISIONS_SQL).map((r) => r.detail).join('\n');
  for (const index of ['photos_approved_at', 'photo_moves_moved_at', 'comments_decided', 'stations_reviewed', 'station_aliases_by', 'location_aliases_by', 'moderation_log_at']) {
    assert.ok(history.includes(index), `${index}\n${history}`);
  }

  // 10. findEvse uses the partial evses_evse_compact index.
  traced.ran.length = 0;
  await findEvse(env, 'PTEDPE1');
  assert.ok(traced.ran[0].plan.some((d) => d.includes('evses_evse_compact')), traced.ran[0].plan.join('\n'));
  for (const r of traced.ran) assert.deepEqual(checkQueryPlan(r.query), [], `${r.query}\n${r.plan.join('\n')}`);

  // 11. relocatePhotos skips the full photos scan when relocate_pending is '0'.
  db.prepare(`UPDATE import_state SET value = '0' WHERE key = 'relocate_pending'`).run();
  traced.ran.length = 0;
  const relocated = await relocatePhotos({ DB: traced, PANORAMAX_TOKEN: 't', STAGING: {} } as never);
  assert.equal(relocated, 0);
  assert.equal(traced.ran.length, 1);
  assert.ok(traced.ran[0].query.includes('import_state'), traced.ran[0].query);

  // 12. stationFeedback: uses station_ratings PK and station_checkins_station index.
  traced.ran.length = 0;
  await stationFeedback(env, 'EDP-LSB-00001', new Date('2026-12-06T00:00:00Z'));
  assert.equal(traced.ran.length, 2);
  assert.ok(traced.ran[1].plan.some((d) => d.includes('station_checkins_station')), traced.ran[1].plan.join('\n'));
  for (const r of traced.ran) {
    assert.deepEqual(checkQueryPlan(r.query), [], `${r.query}\n${r.plan.join('\n')}`);
    if (r.fullscanStep !== undefined) assert.equal(r.fullscanStep, 0, r.query);
  }
});

test('GET /api/v1/locations reads the stations by position and each location by its key', async () => {
  const { db } = buildAnalyzedDb();
  const traced = tracedDb(db);
  const env = { DB: traced } as never;
  await nearLocations(env, { lat: 38.7, lon: -9.1, radius: 5000 }, 50);
  assert.equal(traced.ran.length, 1);
  const plan = traced.ran[0].plan.join('\n');
  assert.ok(plan.includes('stations_lat_lon'), plan);
  assert.match(plan, /SEARCH l USING INDEX sqlite_autoindex_locations_1/);
  await searchLocations(env, 'centro', 20);
  for (const r of traced.ran) assert.deepEqual(checkQueryPlan(r.query), [], `${r.query}\n${r.plan.join('\n')}`);
});

test('uploads page (/conta/envios) uses selections_photo covering index for prolific uploader', async () => {
  const { db } = buildAnalyzedDb();
  const traced = tracedDb(db);
  // Seed a session for prolific uploader u-0 (250 photos, 400 selections in DB).
  const tok = 'test-session-token';
  db.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, 'u-0', '2026-12-01T00:00:00Z', '2099-01-01T00:00:00Z')`)
    .run(await tokenHash(tok));

  traced.ran.length = 0;
  const res = await worker.fetch(
    new Request(`${SITE}/conta/envios?pagina=2`, { headers: { cookie: `${SESSION_COOKIE}=${tok}` } }),
    { DB: traced } as never,
    {} as never,
  );
  assert.equal(res.status, 200);
  const uploadsQ = traced.ran.find((r) => r.query.includes('WITH page AS'))!;
  assert.ok(uploadsQ, 'expected paginated CTE query in uploads.ts');
  assert.ok(uploadsQ.plan.some((d) => d.includes('COVERING INDEX selections_photo')), uploadsQ.plan.join('\n'));
  assert.deepEqual(checkQueryPlan(uploadsQ.query), [], uploadsQ.plan.join('\n'));
  if (uploadsQ.fullscanStep !== undefined) assert.equal(uploadsQ.fullscanStep, 0);
});

test('recentPhotoStations steps across batches when one station dominates newest approvals', async () => {
  const { db } = buildAnalyzedDb();
  // Insert 70 brand-new photos all on one station so batch 1 (LIMIT 60) sees only 1 station.
  const ins = db.prepare(
    `INSERT INTO photos (id, origin, station_id, panoramax_id, status, approved_at, created_at, kind)
     VALUES (?, 'olhaoposto', 'EDP-LSB-00001', ?, 'published', ?, '2026-12-06T00:00:00Z', 'photo')`,
  );
  for (let i = 0; i < 70; i++) {
    const ts = new Date(Date.UTC(2026, 11, 6, 12, 0, i)).toISOString();
    ins.run(`00000000-0000-4000-9000-${String(i).padStart(12, '0')}`, `pano-new-${i}`, ts);
  }
  const traced = tracedDb(db);
  const recent = await recentPhotoStations({ DB: traced } as never);
  assert.equal(recent.length, 3);
  assert.equal(recent[0].id, 'EDP-LSB-00001');
  assert.equal(recent[0].photos.length, 4);
  assert.notEqual(recent[1].id, 'EDP-LSB-00001');
  assert.notEqual(recent[2].id, 'EDP-LSB-00001');
});

test('recentPhotoStations finds older stations behind more than 600 photos of one', async () => {
  const { db } = buildAnalyzedDb();
  const ins = db.prepare(
    `INSERT INTO photos (id, origin, station_id, panoramax_id, status, approved_at, created_at, kind)
     VALUES (?, 'olhaoposto', 'EDP-LSB-00001', ?, 'published', ?, '2026-12-06T00:00:00Z', 'photo')`,
  );
  for (let i = 0; i < 650; i++) {
    const ts = new Date(Date.UTC(2026, 11, 7, 0, 0, i)).toISOString();
    ins.run(`00000000-0000-4000-a000-${String(i).padStart(12, '0')}`, `pano-busy-${i}`, ts);
  }
  const recent = await recentPhotoStations({ DB: tracedDb(db) } as never);
  assert.equal(recent.length, 3);
  assert.equal(recent[0].id, 'EDP-LSB-00001');
  assert.equal(new Set(recent.map((r) => r.id)).size, 3);
});

test('guardrail: an unaliased table before a bare JOIN keeps the joined alias', () => {
  const { tables } = plannerDb();
  assert.equal(aliasMap('SELECT 1 FROM users JOIN photos p ON p.uploader_id = users.id', tables).get('p'), 'photos');
});

test('guardrail: a partial-index scan inside a correlated subquery is rejected', () => {
  const v = checkQueryPlan(
    `SELECT p.id FROM photos p WHERE p.uploader_id = ?
       AND EXISTS (SELECT 1 FROM comments c INDEXED BY comments_open
                    WHERE c.status IN ('pending', 'reported') AND c.body = p.credit)`,
  );
  assert.ok(v.some((x) => x.includes('correlated')), v.join('\n'));
});

test('nophoto facets are served from R2 built by writeSites with zero D1 facet scan', async () => {
  const { db } = buildAnalyzedDb();
  const r2 = fakeR2();
  const traced = tracedDb(db);
  await writeSites({ DB: traced, PICTURES: r2 } as never);
  assert.ok(r2.objects.has(FACETS_KEY));

  traced.ran.length = 0;
  const view = await noPhotoData({ DB: traced, PICTURES: r2 } as never, 'pt', new URL(`${SITE}/postos/sem-foto`));
  assert.ok(view.total > 0);
  assert.equal(
    traced.ran.some((r) => r.query.includes('GROUP BY s.municipality')),
    false,
    'expected R2 facets instead of D1 GROUP BY scan',
  );
});

test('home page and the bell share Cache API memo across repeated requests', async (t) => {
  const store = new Map<string, Response>();
  (globalThis as { caches?: unknown }).caches = {
    default: {
      async match(req: Request) { return store.get(req.url)?.clone(); },
      async put(req: Request, res: Response) { store.set(req.url, res); },
    },
  };
  t.after(() => { delete (globalThis as { caches?: unknown }).caches; });

  const { db } = buildAnalyzedDb();
  const traced = tracedDb(db);

  // Home page: first hit reads D1, second hit serves recentPhotoStations from memo (0 D1 queries).
  const r1 = await worker.fetch(new Request(`${SITE}/`), { DB: traced } as never, {} as never);
  assert.equal(r1.status, 200);
  const afterFirstHome = traced.ran.length;
  assert.ok(afterFirstHome > 0);
  const r2 = await worker.fetch(new Request(`${SITE}/en/`), { DB: traced } as never, {} as never);
  assert.equal(r2.status, 200);
  assert.equal(traced.ran.length, afterFirstHome, 'second home visit should reuse home-recent memo');

  // The bell: the first call reads every list, the next ones (any moderator)
  // only the session.
  const tok = 'bell-tok';
  db.prepare(`UPDATE users SET role = 'moderator' WHERE id = 'u-0'`).run();
  db.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, 'u-0', '2026-12-01T00:00:00Z', '2099-01-01T00:00:00Z')`).run(await tokenHash(tok));
  const bell = async () => (await alertsJson(new Request(`${SITE}/conta/alertas.json`, { headers: { cookie: `${SESSION_COOKIE}=${tok}` } }), { DB: traced } as never)).json();
  traced.ran.length = 0;
  const c1 = await bell();
  const first = traced.ran.length;
  assert.ok(first >= 9);
  assert.deepEqual(await bell(), c1);
  assert.equal(traced.ran.length - first, 1, 'a memo hit only checks the session');
});

test('static SQL guardrails: no index-defeating cursor concatenation and clean ALLOWED_SCANS', () => {
  const srcFiles = readdirSync(SRC_DIR).filter((f) => f.endsWith('.ts'));
  assert.ok(srcFiles.length >= 30);

  for (const f of srcFiles) {
    const text = readFileSync(join(SRC_DIR, f), 'utf8');
    // Catch `col1 || '|' || col2 > ?` style keyset predicates that defeat composite primary keys.
    assert.equal(
      /\|\|\s*['"][^'"]*['"]\s*\|\|\s*[A-Za-z0-9_.]+\s*[<>]=?/.test(text),
      false,
      `${f} compares a concatenated keyset cursor in SQL; use row-value comparison (a, b) > (?, ?)`,
    );
  }

  // Every allowlist entry must point to a real src file and stay strictly bounded.
  assert.ok(ALLOWED_SCANS.length <= 12, `ALLOWED_SCANS grew to ${ALLOWED_SCANS.length}; review D1 quota impact`);
  for (const entry of ALLOWED_SCANS) {
    assert.ok(srcFiles.includes(entry.file), `stale ALLOWED_SCANS file: ${entry.file}`);
    assert.ok(entry.reason.length >= 15, `missing reason for ALLOWED_SCANS entry ${entry.id}`);
  }
});

const LARGE_TABLES = new Set(['stations', 'photos', 'evses', 'locations']);

interface SqlToken {
  kind: 'word' | 'ident' | 'string' | 'punct';
  value: string;
}

// Minimal SQLite lexer: skips comments (preserving token separation so
// `DROP/**/TABLE` stays two tokens), keeps string literals opaque, and unwraps
// quoted identifiers ("...", `...`, [...]). Avoids dynamic RegExp construction.
function tokenizeSql(raw: string): SqlToken[] {
  // Skip optional leading UTF-8 BOM so it is not emitted as punctuation before DROP/ALTER.
  const sql = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
  const tokens: SqlToken[] = [];
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i];
    if (ch <= ' ') { i++; continue; }
    if (ch === '-' && sql[i + 1] === '-') {
      i += 2;
      while (i < n && sql[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && sql[i + 1] === '*') {
      i += 2;
      while (i < n && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '\'') {
      i++;
      let out = '';
      while (i < n) {
        if (sql[i] === '\'' && sql[i + 1] === '\'') { out += '\''; i += 2; continue; }
        if (sql[i] === '\'') { i++; break; }
        out += sql[i++];
      }
      tokens.push({ kind: 'string', value: out });
      continue;
    }
    if (ch === '"' || ch === '`' || ch === '[') {
      const close = ch === '[' ? ']' : ch;
      i++;
      let out = '';
      while (i < n) {
        if (sql[i] === close && close !== ']' && sql[i + 1] === close) { out += close; i += 2; continue; }
        if (sql[i] === close) { i++; break; }
        out += sql[i++];
      }
      tokens.push({ kind: 'ident', value: out });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i++;
      while (i < n && /[A-Za-z0-9_]/.test(sql[i])) i++;
      tokens.push({ kind: 'word', value: sql.slice(start, i) });
      continue;
    }
    tokens.push({ kind: 'punct', value: ch });
    i++;
  }
  return tokens;
}

const isWord = (t: SqlToken | undefined, kw: string) => t?.kind === 'word' && t.value.toUpperCase() === kw;
// SQLite accepts single-quoted strings in table-name positions (DQS), while
// `isWord` still ignores string tokens so `'DROP TABLE photos'` in VALUES is safe.
const isName = (t: SqlToken | undefined) => t?.kind === 'word' || t?.kind === 'ident' || t?.kind === 'string';

// Parses an optional `schema.` prefix and returns the table name + next index.
function readTableName(tokens: SqlToken[], idx: number): { table: string; next: number } | null {
  if (!isName(tokens[idx])) return null;
  if (tokens[idx + 1]?.kind === 'punct' && tokens[idx + 1].value === '.' && isName(tokens[idx + 2])) {
    return { table: tokens[idx + 2].value.toLowerCase(), next: idx + 3 };
  }
  return { table: tokens[idx].value.toLowerCase(), next: idx + 1 };
}

function findMigrationViolations(name: string, rawSql: string): string[] {
  const tokens = tokenizeSql(rawSql);
  const violations: string[] = [];
  // Split into semicolon-delimited statements.
  let start = 0;
  for (let i = 0; i <= tokens.length; i++) {
    if (i < tokens.length && !(tokens[i].kind === 'punct' && tokens[i].value === ';')) continue;
    const stmt = tokens.slice(start, i);
    start = i + 1;
    if (!stmt.length) continue;

    if (isWord(stmt[0], 'DROP') && isWord(stmt[1], 'TABLE')) {
      let pos = 2;
      if (isWord(stmt[pos], 'IF') && isWord(stmt[pos + 1], 'EXISTS')) pos += 2;
      const target = readTableName(stmt, pos);
      if (target && LARGE_TABLES.has(target.table)) {
        violations.push(`${name} drops large table "${target.table}"; avoid table rebuilds on D1`);
      }
    } else if (isWord(stmt[0], 'ALTER') && isWord(stmt[1], 'TABLE')) {
      const target = readTableName(stmt, 2);
      if (target && LARGE_TABLES.has(target.table) && isWord(stmt[target.next], 'ADD')) {
        // Look for CHECK (... IN (...)) bounded strictly to the CHECK (...) expression.
        for (let k = target.next + 1; k < stmt.length; k++) {
          if (isWord(stmt[k], 'CHECK') && stmt[k + 1]?.kind === 'punct' && stmt[k + 1].value === '(') {
            let depth = 1;
            let found = false;
            for (let m = k + 2; m < stmt.length && depth > 0; m++) {
              if (stmt[m].kind === 'punct' && stmt[m].value === '(') depth++;
              else if (stmt[m].kind === 'punct' && stmt[m].value === ')') depth--;
              else if (depth > 0 && isWord(stmt[m], 'IN') && stmt[m + 1]?.kind === 'punct' && stmt[m + 1].value === '(') {
                found = true;
                break;
              }
            }
            if (found) {
              violations.push(`${name} adds an enum CHECK constraint on large table "${target.table}"; validate enums in TypeScript`);
              break;
            }
          }
        }
      }
    }
  }
  return violations;
}

test('migration guardrails: no table rebuilds or enum CHECKs on large tables after 0039', () => {
  const migDir = join(import.meta.dirname, '..', 'migrations');
  const files = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const num = Number(f.slice(0, 4));
    if (!(num > 39)) continue;
    const violations = findMigrationViolations(f, readFileSync(join(migDir, f), 'utf8'));
    assert.deepEqual(violations, [], violations.join('\n'));
  }

  // Verify detector handles unquoted/quoted/schema-qualified identifiers, comment-separated
  // keywords, optional COLUMN keyword, and ignores commands inside SQL string literals.
  assert.equal(findMigrationViolations('0040.sql', 'DROP TABLE photos;').length, 1);
  assert.equal(findMigrationViolations('0040.sql', 'DROP TABLE IF EXISTS "photos";').length, 1);
  assert.equal(findMigrationViolations('0040.sql', 'DROP TABLE `stations`;').length, 1);
  assert.equal(findMigrationViolations('0040.sql', 'DROP TABLE [evses];').length, 1);
  assert.equal(findMigrationViolations('0040.sql', 'DROP TABLE main.photos;').length, 1);
  assert.equal(findMigrationViolations('0040.sql', 'DROP/**/TABLE photos;').length, 1);
  assert.equal(findMigrationViolations('0040.sql', '\uFEFFDROP TABLE photos;').length, 1);
  assert.equal(findMigrationViolations('0040.sql', "DROP TABLE 'photos';").length, 1);
  assert.equal(findMigrationViolations('0040.sql', 'ALTER TABLE "photos" ADD COLUMN x TEXT CHECK (x IN (\'a\', \'b\'));').length, 1);
  assert.equal(findMigrationViolations('0040.sql', "ALTER TABLE 'photos' ADD COLUMN kind TEXT CHECK (kind IN ('a','b'));").length, 1);
  assert.equal(findMigrationViolations('0040.sql', 'ALTER TABLE photos ADD kind_v2 TEXT CHECK (kind_v2 IN (\'photo\', \'plate\'));').length, 1);
  assert.equal(findMigrationViolations('0040.sql', 'ALTER TABLE main.photos ADD COLUMN kind_v2 TEXT CHECK (kind_v2 IN (\'photo\', \'plate\'));').length, 1);
  assert.equal(findMigrationViolations('0040.sql', 'ALTER TABLE [locations] ADD COLUMN x TEXT CHECK (x IN (\'a\'));').length, 1);
  assert.deepEqual(findMigrationViolations('0040.sql', 'DROP TABLE photos_copy; ALTER TABLE photos ADD COLUMN note TEXT;'), []);
  assert.deepEqual(findMigrationViolations('0040.sql', 'ALTER TABLE review_queue ADD COLUMN x TEXT CHECK (x IN (\'a\'));'), []);
  assert.deepEqual(findMigrationViolations('0040.sql', `INSERT INTO import_state VALUES ('k', 'DROP TABLE photos');`), []);
  assert.deepEqual(findMigrationViolations('0040.sql', 'ALTER TABLE photos ADD COLUMN x INTEGER CHECK (x >= 0) GENERATED ALWAYS AS (id IN (1, 2)) VIRTUAL;'), []);
});

test('published_photos O(1) counter trigger stays accurate across inserts, transitions and deletes', () => {
  const { db } = buildAnalyzedDb();
  const count = () => Number((db.prepare(`SELECT value FROM import_state WHERE key = 'published_photos'`).get() as { value: string }).value);
  const actual = () => Number((db.prepare(`SELECT COUNT(*) AS n FROM photos WHERE status = 'published'`).get() as { n: number }).n);
  assert.equal(count(), actual());

  db.prepare(`INSERT INTO photos (id, station_id, status, created_at) VALUES ('cnt-1', 'EDP-LSB-00001', 'pending', '2026-12-10T00:00:00Z')`).run();
  assert.equal(count(), actual());
  db.prepare(`UPDATE photos SET status = 'published' WHERE id = 'cnt-1'`).run();
  assert.equal(count(), actual());
  db.prepare(`UPDATE photos SET status = 'hidden' WHERE id = 'cnt-1'`).run();
  assert.equal(count(), actual());
  db.prepare(`UPDATE photos SET status = 'published' WHERE id = 'cnt-1'`).run();
  assert.equal(count(), actual());
  db.prepare(`DELETE FROM photos WHERE id = 'cnt-1'`).run();
  assert.equal(count(), actual());
});

test('station, location and credit HTML pages reuse Cache API memo (zero D1 queries on repeat hits)', async (t) => {
  const store = new Map<string, Response>();
  (globalThis as { caches?: unknown }).caches = {
    default: {
      async match(req: Request) { return store.get(req.url)?.clone(); },
      async put(req: Request, res: Response) { store.set(req.url, res); },
    },
  };
  t.after(() => { delete (globalThis as { caches?: unknown }).caches; });

  const { db } = buildAnalyzedDb();
  const traced = tracedDb(db);

  // Station page: first hit reads D1, second hit (and feedback) reuses memo.
  traced.ran.length = 0;
  assert.equal((await worker.fetch(new Request(`${SITE}/postos/EDP-LSB-00001`), { DB: traced } as never, {} as never)).status, 200);
  const afterStation = traced.ran.length;
  assert.ok(afterStation > 0);
  assert.equal((await worker.fetch(new Request(`${SITE}/postos/EDP-LSB-00001`), { DB: traced } as never, {} as never)).status, 200);
  assert.equal((await worker.fetch(new Request(`${SITE}/api/v1/stations/EDP-LSB-00001/feedback`), { DB: traced } as never, {} as never)).status, 200);
  assert.equal(traced.ran.length, afterStation, 'repeat station HTML and feedback hits should reuse memo');

  // Station JSON: the station comes from the same memo, its location's photos
  // from the location's. Only the first hit reads D1, and only the location.
  traced.ran.length = 0;
  assert.equal((await worker.fetch(new Request(`${SITE}/api/v1/stations/EDP-LSB-00001`), { DB: traced } as never, {} as never)).status, 200);
  const afterJson = traced.ran.length;
  assert.ok(!traced.ran.some((r) => /FROM evses WHERE station_id/.test(r.query)), 'the station JSON should reuse the station memo');
  assert.equal((await worker.fetch(new Request(`${SITE}/api/v1/stations/EDP-LSB-00001`), { DB: traced } as never, {} as never)).status, 200);
  assert.equal(traced.ran.length, afterJson, 'repeat station JSON hit should reuse both memos');

  // Location page: second hit reuses memo.
  store.clear();
  traced.ran.length = 0;
  assert.equal((await worker.fetch(new Request(`${SITE}/locais/HUB-w0`), { DB: traced } as never, {} as never)).status, 200);
  const afterLocation = traced.ran.length;
  assert.ok(afterLocation > 0);
  assert.equal((await worker.fetch(new Request(`${SITE}/locais/HUB-w0`), { DB: traced } as never, {} as never)).status, 200);
  assert.equal(traced.ran.length, afterLocation, 'repeat location HTML hit should reuse memo');

  // Credit page: second hit reuses memo.
  traced.ran.length = 0;
  assert.equal((await worker.fetch(new Request(`${SITE}/p/00000000-0000-4000-8000-000000000001`), { DB: traced } as never, {} as never)).status, 200);
  const afterCredit = traced.ran.length;
  assert.ok(afterCredit > 0);
  assert.equal((await worker.fetch(new Request(`${SITE}/p/00000000-0000-4000-8000-000000000001`), { DB: traced } as never, {} as never)).status, 200);
  assert.equal(traced.ran.length, afterCredit, 'repeat credit HTML hit should reuse memo');
});
