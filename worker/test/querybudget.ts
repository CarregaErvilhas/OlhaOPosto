// D1 Free quota guardrails: checks every SQL query executed from worker/src/
// against EXPLAIN QUERY PLAN on a production-shaped, ANALYZE'd SQLite schema.
//
// Why: D1 Free stops every read and write until 00:00 UTC once a day reads 5M
// rows. Unindexed full-table scans or correlated subquery scans are invisible
// on 5-row unit test databases, yet blow through the quota in minutes in prod.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS_DIR = join(import.meta.dirname, '..', 'migrations');

// Partial indexes whose rows are bounded by an active/pending subset (or an
// ordered small queue) rather than growing with the entire table.
const ALLOWED_PARTIAL_INDEXES = new Set([
  'comments_open',
  'comments_recent',
  'comments_deleted',
  'station_checkins_deleted',
  'photo_moves_tags',
  'photos_site_tag_old',
  'photos_author_tag_old',
  'selections_credit_pending',
  'selections_lost',
  'selections_unpublished',
  'stations_alert_candidates',
  'stations_manual_pending',
  'users_osm_key_null',
  'purge_queue_queued',
]);

// Tables whose row count is intrinsically small/bounded (queues, active flags,
// short rolling windows, or a handful of state keys).
const SMALL_BOUNDED_TABLES = new Set([
  'import_state',
  'photo_flags',
  'location_successors',
  'location_changes',
  'purge_queue',
]);

export interface AllowedScan {
  id: string;
  file: string;
  reason: string;
  match: RegExp;
}

// The ONLY table scans allowed on unbounded tables. Every entry must be
// protected by R2 precomputation, 24h edge cache, memo(), a low-frequency cron,
// or an explicit admin-only search. Adding to this list requires careful review
// against the 5M rows/day D1 Free budget.
export const ALLOWED_SCANS: readonly AllowedScan[] = [
  {
    id: 'sites-stations',
    file: 'sites.ts',
    reason: 'Hourly cron gated by 5-row fingerprint; served from R2 _internal/map/sites.json',
    match: /^SELECT s\.id, s\.name, s\.address, s\.code, s\.lat, s\.lon, s\.location_id, s\.municipality, s\.opc, s\.operator, s\.osm_ref, EXISTS \(SELECT 1 FROM selections sel JOIN photos ph ON ph\.id = sel\.photo_id WHERE sel\.target = s\.id/,
  },
  {
    id: 'sites-locations',
    file: 'sites.ts',
    reason: 'Hourly cron gated by 5-row fingerprint; served from R2 _internal/map/sites.json',
    match: /^SELECT l\.id, l\.hub_id, l\.level, l\.name, l\.address, l\.municipality, l\.osm_element, l\.lat, l\.lon, EXISTS \(SELECT 1 FROM selections sel JOIN photos ph ON ph\.id = sel\.photo_id WHERE sel\.target = l\.id/,
  },
  {
    id: 'sitemap-stations',
    file: 'data.ts',
    reason: '/sitemap.xml, precomputed daily in R2 _internal/sitemap.xml and cached 24h',
    match: /^SELECT s\.id, max\(s\.updated_at, coalesce\(\(SELECT max\(e\.updated_at\) FROM evses e/,
  },
  {
    id: 'sitemap-locations',
    file: 'data.ts',
    reason: '/sitemap.xml, precomputed daily in R2 _internal/sitemap.xml and cached 24h',
    match: /^SELECT l\.id, l\.updated_at AS lastmod FROM locations l WHERE l\.status = 'active' AND \(NOT EXISTS \(SELECT 1 FROM stations s WHERE s\.location_id = l\.id OR s\.area_id = l\.id\)/,
  },
  {
    id: 'sitemap-photos',
    file: 'photopage.ts',
    reason: '/sitemap.xml, precomputed daily in R2 _internal/sitemap.xml and cached 24h',
    match: /^SELECT p\.id, p\.station_id, p\.evse_compact, p\.location_id, p\.approved_at, p\.panoramax_id, EXISTS \(SELECT 1 FROM selections sel WHERE sel\.target = coalesce\(p\.location_id, p\.evse_compact, p\.station_id\)/,
  },
  {
    id: 'export-photos',
    file: 'photoapi.ts',
    reason: '/api/v1/photos.json, precomputed in R2 _internal/export/photos.json via fingerprint cron',
    match: /^SELECT p\.id, p\.origin, p\.station_id, p\.evse_compact, p\.kind, p\.location_id, p\.part, p\.uploader_id, p\.panoramax_set, p\.panoramax_id, p\.credit, p\.license, p\.taken_at, p\.approved_at, p\.created_at, p\.status, p\.refusal_reason, p\.refusal_note, EXISTS \(SELECT 1 FROM selections sel WHERE sel\.target = coalesce\(p\.location_id, p\.evse_compact, p\.station_id\).*ORDER BY p\.station_id, p\.evse_compact, p\.approved_at, p\.id$/,
  },
  {
    id: 'main-photos',
    file: 'data.ts',
    reason: '/api/v1/main-photos, cached 5m via memo() and purged on changes',
    match: /^SELECT sel\.target, sel\.station_id, s\.code, p\.credit, p\.panoramax_id, p\.id AS photo_id, sel\.published_at FROM selections sel JOIN photos p ON p\.id = sel\.photo_id JOIN stations s ON s\.id = sel\.station_id/,
  },
  {
    id: 'nophoto-facets-fallback',
    file: 'data.ts',
    reason: 'Fallback when R2 _internal/nophoto/facets.json is absent; cached 10m via memo()',
    match: /^SELECT s\.municipality, s\.opc, s\.operator, COUNT\(\*\) AS n FROM stations s WHERE \(s\.status = 'active' OR \(s\.status = 'missing_from_nap' AND s\.lifecycle = 'operating'\)\) AND s\.access IS NOT 'customers' AND NOT EXISTS/,
  },
  {
    id: 'ranking',
    file: 'points.ts',
    reason: '/ranking and /api/v1/ranking, cached 5m via memo()',
    match: /^SELECT COALESCE\(u\.pseudonym, u\.osm_name\) AS name, SUM\(CASE WHEN \?1 = 'all' OR p\.month = \?2 THEN p\.points ELSE 0 END\) AS score/,
  },
  {
    id: 'cron-relocate',
    file: 'relocate.ts',
    reason: '6-hour cron (4 runs/day) scanning published photos for wrong gallery',
    match: /^WITH found AS \( SELECT p\.id, p\.station_id, p\.evse_compact, p\.kind, p\.location_id, p\.part, p\.credit, p\.taken_at, p\.created_at, p\.panoramax_set, p\.panoramax_id, p\.approved_at FROM photos p JOIN galleries o ON o\.upload_set = p\.panoramax_set/,
  },
  {
    id: 'cron-missing-mains',
    file: 'construction.ts',
    reason: '6-hour cron (4 runs/day) over published photos, about 3 rows read per photo',
    match: /^SELECT p\.id, p\.station_id, COALESCE\(p\.approved_by, p\.uploader_id\) AS by FROM photos p JOIN stations s ON s\.id = p\.station_id/,
  },
  {
    id: 'admin-users-search',
    file: 'admin.ts',
    reason: 'Admin-only substring LIKE search over small users table',
    match: /^SELECT u\.id, u\.osm_name, u\.role, u\.last_login_at, u\.promoted_at, COALESCE\(p\.pseudonym, p\.osm_name\) AS promoted_by_name FROM users u LEFT JOIN users p ON p\.id = u\.promoted_by WHERE u\.osm_name LIKE \? ESCAPE/,
  },
];

export interface PlanRow {
  id: number;
  parent: number;
  detail: string;
}

// Seeds a realistic multi-thousand-row database and runs ANALYZE so SQLite's
// query planner makes the same index choices it makes in production.
export function buildAnalyzedDb(): { db: DatabaseSync; tables: Set<string> } {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIGRATIONS_DIR).filter((n) => n.endsWith('.sql')).sort()) {
    db.exec(readFileSync(join(MIGRATIONS_DIR, f), 'utf8'));
  }

  db.exec('BEGIN');
  const insLoc = db.prepare(
    `INSERT INTO locations (id, level, name, hub_id, lat, lon, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 0; i < 200; i++) {
    const isHub = i % 3 === 0;
    const id = isHub ? `HUB-w${i}` : `EST-w${i}`;
    const hubId = !isHub && i < 120 ? `HUB-w${Math.floor(i / 3) * 3}` : null;
    insLoc.run(id, isHub ? 'hub' : 'estacao', `Loc ${i}`, hubId, 38.7 + i * 0.001, -9.1, i < 190 ? 'active' : 'dissolved', '2026-12-01T00:00:00Z');
  }

  const insSt = db.prepare(
    `INSERT INTO stations (id, code, opc, operator, name, municipality, lat, lon, source, status, osm_ref, lifecycle, location_id, area_id, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 0; i < 2000; i++) {
    const osm = i >= 1850;
    const status = osm ? (i < 1950 ? 'active' : 'missing_from_osm') : (i < 1800 ? 'active' : 'missing_from_nap');
    const id = osm ? `OSM-w${i}` : `EDP-LSB-${String(i).padStart(5, '0')}`;
    const loc = i < 600 ? `HUB-w${(i % 60) * 3}` : null;
    const area = i < 300 ? `EST-w${(i % 40) * 3 + 1}` : null;
    insSt.run(
      id, `LSB-${i}`, `OPC${i % 30}`, `Operator ${i % 30}`, `Station ${i}`, `Mun${i % 100}`,
      38.7 + (i % 100) * 0.001, -9.1 - Math.floor(i / 100) * 0.001,
      osm ? 'osm' : 'nap', status, `node/${i}`,
      osm ? (i < 1900 ? 'construction' : 'operating') : null,
      loc, area, '2026-12-01T00:00:00Z',
    );
  }

  const insEv = db.prepare(
    `INSERT INTO evses (station_id, point_id, evse_id, evse_compact, connector, max_kw, dc, status, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 0; i < 4000; i++) {
    const sid = `EDP-LSB-${String(i % 1800).padStart(5, '0')}`;
    insEv.run(sid, `P${i}`, `PT*EDP*E*${i}`, `PTEDPE${i}`, 'CCS', 50, 1, 'active', '2026-12-01T00:00:00Z');
  }

  const insU = db.prepare(
    `INSERT INTO users (id, osm_uid, osm_name, pseudonym, pseudonym_key, osm_key, role, created_at, last_login_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 0; i < 200; i++) {
    const day = String(1 + (i % 28)).padStart(2, '0');
    const ts = `2026-11-${day}T12:${String(i % 60).padStart(2, '0')}:00Z`;
    insU.run(
      `u-${i}`, 1000 + i, `User${i}`, i < 50 ? `Nick${i}` : null, i < 50 ? `nick${i}` : null,
      `user${i}`, i === 0 ? 'admin' : 'contributor', ts, ts,
    );
  }

  const insP = db.prepare(
    `INSERT INTO photos (id, origin, station_id, evse_compact, uploader_id, panoramax_set, panoramax_id, status, approved_by, approved_at, created_at, kind, location_id, part, site_tag_old, author_tag_old)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 0; i < 1000; i++) {
    const sid = `EDP-LSB-${String(i % 400).padStart(5, '0')}`;
    const uploader = i < 250 ? 'u-0' : `u-${1 + (i % 19)}`;
    const status = i < 880 ? 'published' : i < 920 ? 'pending' : i < 930 ? 'hidden' : 'removed';
    const d = new Date(Date.UTC(2026, 8, 1) + i * 2 * 3_600_000).toISOString();
    const isLoc = i % 5 === 0;
    insP.run(
      `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      'olhaoposto', sid, !isLoc && i % 3 === 0 ? `PTEDPE${i % 400}` : null, uploader,
      `set-${i % 100}`, status !== 'pending' ? `pano-${i}` : null, status,
      status !== 'pending' ? 'u-0' : null, status !== 'pending' ? d : null, d,
      !isLoc && i % 10 === 0 ? 'plate' : 'photo',
      isLoc ? `HUB-w${(i % 50) * 3}` : null, isLoc ? 'overview' : null,
      i < 5 ? 'OLD-1' : null, i < 5 ? 'OldName' : null,
    );
  }

  const insSel = db.prepare(
    `INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at, lost_at, credit_pending)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 0; i < 400; i++) {
    const sid = `EDP-LSB-${String(i).padStart(5, '0')}`;
    const pid = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
    insSel.run(
      sid, sid, pid, '2026-12-01T00:00:00Z',
      i < 380 ? '2026-12-01T00:00:00Z' : null,
      i >= 390 ? '2026-12-02T00:00:00Z' : null,
      i < 5 ? 1 : 0,
    );
  }

  const insPt = db.prepare(
    `INSERT INTO points (user_id, photo_id, points, reason, month, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 0; i < 1200; i++) {
    const uid = i < 500 ? 'u-0' : `u-${1 + (i % 19)}`;
    const pid = `00000000-0000-4000-8000-${String((i % 880) + 1).padStart(12, '0')}`;
    insPt.run(uid, pid, 1, i % 4 === 0 ? 'first_photo' : 'approved', '2026-12', '2026-12-01T00:00:00Z');
  }

  const insGal = db.prepare(
    `INSERT INTO galleries (kind, ref, upload_set, lat, lon, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 0; i < 100; i++) {
    insGal.run('station', `EDP-LSB-${String(i).padStart(5, '0')}`, `set-${i}`, 38.7, -9.1, '2026-12-01T00:00:00Z');
  }

  const insMove = db.prepare(
    `INSERT INTO photo_moves (photo_id, from_category, from_station, to_category, to_station, moved_by, moved_at, tags_synced_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 0; i < 80; i++) {
    const pid = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
    const ts = new Date(Date.UTC(2026, 10, 1) + i * 3_600_000).toISOString();
    insMove.run(pid, 'posto', 'EDP-LSB-00001', 'chapa', 'EDP-LSB-00001', 'u-0', ts, i < 5 ? null : ts);
  }

  const insAlias = db.prepare(
    `INSERT INTO station_aliases (old_id, new_id, created_at) VALUES (?, ?, ?)`,
  );
  for (let i = 1800; i < 1830; i++) {
    insAlias.run(`EDP-LSB-${String(i).padStart(5, '0')}`, `EDP-LSB-${String(i - 1800).padStart(5, '0')}`, '2026-12-01T00:00:00Z');
  }

  const insC = db.prepare(
    `INSERT INTO comments (id, station_id, user_id, body, status, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 0; i < 100; i++) {
    const status = i < 85 ? 'published' : i < 90 ? 'pending' : i < 95 ? 'reported' : i < 98 ? 'hidden' : 'deleted';
    insC.run(`c-${i}`, `EDP-LSB-${String(i % 50).padStart(5, '0')}`, `u-${i % 20}`, 'ok', status, '2026-12-01T00:00:00Z');
  }

  // Comments on sockets and on locations too.
  db.exec(`UPDATE comments SET point_id = (SELECT MIN(e.point_id) FROM evses e WHERE e.station_id = comments.station_id) WHERE rowid % 4 = 0`);
  const insCL = db.prepare(`INSERT INTO comments (id, location_id, user_id, body, status, created_at) VALUES (?, ?, ?, 'ok', ?, '2026-12-01T00:00:00Z')`);
  for (let i = 0; i < 40; i++) insCL.run(`cl-${i}`, i % 3 === 0 ? `HUB-w${i}` : `EST-w${i}`, `u-${i % 20}`, i < 35 ? 'published' : 'pending');

  const insCR = db.prepare(
    `INSERT INTO comment_reports (comment_id, user_id, reported_at) VALUES (?, ?, ?)`,
  );
  for (let i = 0; i < 40; i++) {
    insCR.run(`c-${90 + (i % 5)}`, `u-${i}`, '2026-12-01T00:00:00Z');
  }

  const insFlag = db.prepare(`INSERT INTO photo_flags (photo_id, suggested, flagged_at) VALUES (?, ?, ?)`);
  for (let i = 0; i < 5; i++) {
    insFlag.run(`00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, 'chapa', '2026-12-01T00:00:00Z');
  }

  const insSucc = db.prepare(`INSERT INTO location_successors (location_id, successor_id) VALUES (?, ?)`);
  for (let i = 190; i < 200; i++) {
    const id = i % 3 === 0 ? `HUB-w${i}` : `EST-w${i}`;
    insSucc.run(id, i % 3 === 0 ? 'HUB-w0' : 'EST-w1');
  }

  const insCh = db.prepare(`INSERT INTO location_changes (changed_at, location_id, change) VALUES (?, ?, ?)`);
  for (let i = 0; i < 50; i++) {
    insCh.run(`2026-12-01T00:${String(i).padStart(2, '0')}:00Z`, `HUB-w${(i % 20) * 3}`, 'changed');
  }

  const insPurge = db.prepare(`INSERT INTO purge_queue (url, queued_at) VALUES (?, ?)`);
  for (let i = 0; i < 5; i++) insPurge.run(`https://pictures.ocarroeletrico.com/T${i}.jpg`, '2026-12-01T00:00:00Z');

  const insRat = db.prepare(`INSERT INTO station_ratings (station_id, user_id, stars, updated_at) VALUES (?, ?, ?, ?)`);
  for (let i = 0; i < 120; i++) {
    insRat.run(`EDP-LSB-${String(i % 40).padStart(5, '0')}`, `u-${i % 60}`, 1 + (i % 5), '2026-12-01T00:00:00Z');
  }

  const insChk = db.prepare(
    `INSERT INTO station_checkins (id, station_id, point_id, user_id, outcome, tags, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 0; i < 200; i++) {
    const sid = `EDP-LSB-${String(i % 50).padStart(5, '0')}`;
    const ts = new Date(Date.UTC(2026, 10, 1) + i * 3_600_000).toISOString();
    insChk.run(`chk-${i}`, sid, i % 2 === 0 ? `P${i % 50}` : null, `u-${i % 40}`, i % 3 === 0 ? 'issue' : 'ok', i % 3 === 0 ? '["rfid_failed"]' : '[]', ts);
  }

  db.exec('COMMIT');
  db.exec('ANALYZE');

  const tables = new Set(
    (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map((r) => r.name),
  );
  return { db, tables };
}

let shared: { db: DatabaseSync; tables: Set<string> } | null = null;

export function plannerDb(): { db: DatabaseSync; tables: Set<string> } {
  return (shared ??= buildAnalyzedDb());
}

// Extracts alias -> real table name mappings from a SQL query so SCAN of an
// alias (e.g. "SCAN sel" or "SCAN p") resolves to its real table name while
// CTE / subquery aliases ("SCAN page", "SCAN r") are recognised as non-tables.
export function aliasMap(sql: string, tables: Set<string>): Map<string, string> {
  const map = new Map<string, string>();
  for (const t of tables) map.set(t.toLowerCase(), t.toLowerCase());
  const re = /\b(?:FROM|JOIN|UPDATE|INTO)\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+(?:AS\s+)?(?!(?:WHERE|ON|SET|JOIN|LEFT|RIGHT|INNER|CROSS|OUTER|GROUP|ORDER|LIMIT|UNION|VALUES|SELECT|USING|INDEXED|NOT)\b)([A-Za-z_][A-Za-z0-9_]*))?/gi;
  const kw = new Set(['WHERE', 'ON', 'SET', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'CROSS', 'OUTER', 'GROUP', 'ORDER', 'LIMIT', 'UNION', 'VALUES', 'SELECT', 'USING', 'INDEXED', 'NOT']);
  for (const m of sql.matchAll(re)) {
    const tbl = m[1].toLowerCase();
    if (!tables.has(tbl)) continue;
    const alias = m[2];
    if (alias && !kw.has(alias.toUpperCase())) map.set(alias.toLowerCase(), tbl);
  }
  return map;
}

export function normalizeSql(sql: string): string {
  return sql.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ').trim();
}

export function explainPlan(sql: string): PlanRow[] {
  const { db } = plannerDb();
  return db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as unknown as PlanRow[];
}

export function checkQueryPlan(sql: string): string[] {
  const norm = normalizeSql(sql);
  if (!/^(SELECT|WITH|UPDATE|DELETE)\b/i.test(norm)) return [];
  // The terms of each compound SELECT, by nesting level: D1 takes 5 at most.
  const terms: number[] = [1];
  let most = 1;
  for (const m of norm.replace(/'[^']*'/g, "''").matchAll(/[()]|\b(?:UNION(?: ALL)?|EXCEPT|INTERSECT)\b/gi)) {
    if (m[0] === '(') terms.push(1);
    else if (m[0] === ')') terms.pop();
    else most = Math.max(most, ++terms[terms.length - 1]);
  }
  if (most > 5) return [`compound SELECT with ${most} terms; D1 takes at most 5`];
  const { tables } = plannerDb();
  const plan = explainPlan(sql);
  const byId = new Map(plan.map((r) => [r.id, r]));
  const aliases = aliasMap(norm, tables);
  const violations: string[] = [];

  const insideCorrelated = (row: PlanRow): boolean => {
    let cur = byId.get(row.parent);
    while (cur) {
      if (/\bCORRELATED\b/.test(cur.detail)) return true;
      cur = byId.get(cur.parent);
    }
    return false;
  };

  for (const row of plan) {
    const d = row.detail;
    if (/\bAUTOMATIC\b.*\bINDEX\b/.test(d)) {
      violations.push(`ephemeral automatic index scan (${d})`);
      continue;
    }
    if (!/^SCAN\b/.test(d) || d === 'SCAN CONSTANT ROW' || /\bVIRTUAL TABLE\b/.test(d)) continue;
    const m = d.match(/^SCAN\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+EXISTS)?(?:\s+USING\s+(?:COVERING\s+)?INDEX\s+([A-Za-z_][A-Za-z0-9_]*))?/);
    if (!m) continue;
    const realTable = aliases.get(m[1].toLowerCase());
    if (!realTable) continue; // CTE or derived subquery, not a physical table
    const idx = m[2];
    // Newer SQLite marks a subquery scan as `SCAN t EXISTS`: it may repeat per outer row.
    if (insideCorrelated(row) || /^SCAN\s+\S+\s+EXISTS\b/.test(d)) {
      violations.push(`correlated subquery scans table "${realTable}" (${d})`);
      continue;
    }
    if (idx && ALLOWED_PARTIAL_INDEXES.has(idx)) continue;
    if (SMALL_BOUNDED_TABLES.has(realTable)) continue;
    if (ALLOWED_SCANS.some((a) => a.match.test(norm))) continue;
    violations.push(`unapproved full scan of table "${realTable}" (${d})`);
  }
  return violations;
}

// Called automatically by test/d1.ts for every query prepared from worker/src/.
// A violation is recorded, never thrown: the app may catch an error from an
// optional query and carry on, which would hide a prohibited plan. The test
// process fails at exit instead (see below). Only passing SQL is cached, so a
// failing query is reported again by every later preparation.
const passed = new Set<string>();
export const planViolations: string[] = [];

export function assertQueryPlan(sql: string, origin?: string): void {
  const norm = normalizeSql(sql);
  if (!/^(SELECT|WITH|UPDATE|DELETE)\b/i.test(norm)) return;
  if (passed.has(norm)) return;
  const violations = checkQueryPlan(sql);
  if (!violations.length) {
    passed.add(norm);
    return;
  }
  const planText = explainPlan(sql).map((r) => `  ${r.detail}`).join('\n');
  const message =
    `D1 query guardrail failed${origin ? ` (${origin})` : ''}:\n` +
    violations.map((v) => `  - ${v}`).join('\n') +
    `\nSQL: ${norm}\nEXPLAIN QUERY PLAN:\n${planText}\n` +
    `Fix by adding an index, rewriting the query (e.g. paginate/CROSS JOIN/UNION ALL), ` +
    `or — only for cached/cron queries — registering it in worker/test/querybudget.ts ALLOWED_SCANS.`;
  if (!planViolations.includes(message)) planViolations.push(message);
}

process.on('exit', () => {
  if (!planViolations.length) return;
  console.error(`\n${planViolations.length} prohibited D1 query plan(s):\n\n${planViolations.join('\n\n')}`);
  process.exitCode = 1;
});
