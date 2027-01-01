// Pure part of the station import: feed -> rows -> diff against D1 -> SQL.
// No I/O here, so it can be unit tested (test/stations.test.ts).

import type { FeedPlanned } from './construction.ts';
import type { FeedRemoved } from './removed.ts';
import type { FeedHub, FeedStationArea } from './locations.ts';
import type { FeedHints, FeedQuestion } from './questions.ts';

export interface FeedPoint {
  id: string;
  evse?: string | null;   // NAP EVSE code as published, PT*EDP*E*LSB*90050*01
  kw?: number | null;
  connector?: string | null;
  dc?: boolean;
}

export interface FeedSite {
  id: string;
  code?: string | null;
  operatorId?: string | null;
  operator?: string | null;
  name?: string | null;
  address?: string | null;
  city?: string | null;
  region?: string | null;
  lat: number;
  lon: number;
  osm?: { element?: string | null; name?: string | null; access?: string | null } | null;
  points?: FeedPoint[];
}

export interface Feed {
  schema: number;
  generatedAt: string;
  sites: FeedSite[];
  // Stations under construction or planned, from OSM (scripts/lib/construction.ts).
  // Absent in feeds older than that array.
  planned?: FeedPlanned[];
  // Stations OSM maps as in service that the NAP does not publish.
  operating?: FeedPlanned[];
  // Places that may have a charger, to check on site.
  toConfirm?: FeedPlanned[];
  // What people can answer on site, and what to tell them (scripts/lib/questions.ts).
  questions?: FeedQuestion[];
  questionHints?: FeedHints;
  // The private chargers (OSM's access=private): only ids, and none of them in
  // the other arrays. Absent in older feeds.
  private?: string[];
  // Chargers OSM says were taken away (scripts/lib/removed.ts).
  removed?: FeedRemoved[];
  // Hubs and station areas (scripts/lib/locations.ts). Absent in older feeds.
  stationAreas?: FeedStationArea[];
  hubs?: FeedHub[];
}

export interface StationRow {
  id: string;
  code: string | null;
  opc: string | null;
  operator: string | null;
  name: string | null;
  address: string | null;
  municipality: string | null;
  region: string | null;
  lat: number;
  lon: number;
  osm_ref: string | null;
  access: string | null;   // 'customers', or null: what decides if it is listed
}

export interface EvseRow {
  station_id: string;
  point_id: string;
  evse_id: string | null;
  evse_compact: string | null;
  connector: string | null;
  max_kw: number | null;
  dc: 0 | 1;
}

// What D1 already has. Only the columns the import owns, plus status/source.
export interface CurrentStation extends StationRow {
  source: string;
  status: string;
}

export interface CurrentEvse extends EvseRow {
  status: string;
}

const STATION_FIELDS = ['code', 'opc', 'operator', 'name', 'address', 'municipality',
  'region', 'lat', 'lon', 'osm_ref', 'access'] as const;
const EVSE_FIELDS = ['evse_id', 'evse_compact', 'connector', 'max_kw', 'dc'] as const;

export const STATION_COLUMNS = ['id', ...STATION_FIELDS] as const;
export const EVSE_COLUMNS = ['station_id', 'point_id', ...EVSE_FIELDS] as const;

const MAX_ID = 120;
const MAX_CODE = 120;
const MAX_SHORT = 64;
const MAX_NAME = 200;
const MAX_ADDRESS = 300;

const str = (v: unknown, max?: number): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\u0000/g, '').trim();
  if (!s) return null;
  if (max === undefined || s.length <= max) return s;
  let cut = s.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut.trimEnd() || null;
};

// The EVSE code without the `*` (PTEDPELSB9005001), for links. Nothing else is
// normalised: OSM's ref:EU:EVSE matches the NAP code as published, leading
// zeros included. Not unique: a few operators publish one code on two sites.
export const compactEvse = (evse: string | null): string | null =>
  evse === null ? null : evse.replace(/\*/g, '') || null;

export function validateFeed(feed: unknown): Feed {
  const f = feed as Feed;
  // Schema 2 is schema 1 without hubs (scripts/lib/locations.ts).
  if (!f || (f.schema !== 1 && f.schema !== 2) || !Array.isArray(f.sites) || typeof f.generatedAt !== 'string') {
    throw new Error('feed: unexpected shape (schema 1 or 2 with generatedAt and sites[] expected)');
  }
  if (f.planned !== undefined && !Array.isArray(f.planned)) throw new Error('feed: planned must be an array');
  if (f.operating !== undefined && !Array.isArray(f.operating)) throw new Error('feed: operating must be an array');
  if (f.toConfirm !== undefined && !Array.isArray(f.toConfirm)) throw new Error('feed: toConfirm must be an array');
  if (f.questions !== undefined && !Array.isArray(f.questions)) throw new Error('feed: questions must be an array');
  if (f.private !== undefined && !Array.isArray(f.private)) throw new Error('feed: private must be an array');
  if (f.removed !== undefined && !Array.isArray(f.removed)) throw new Error('feed: removed must be an array');
  return f;
}

// The ids nobody may see: the feed's `private`, and any station whose own
// `access` says so (a feed from before that array).
export function privateIds(feed: Feed): Set<string> {
  const ids = new Set<string>();
  for (const raw of feed.private ?? []) {
    const id = str(raw);
    if (id) ids.add(id);
  }
  for (const s of feed.sites) if (s.osm?.access === 'private' && str(s.id)) ids.add(str(s.id)!);
  for (const p of [...(feed.planned ?? []), ...(feed.operating ?? []), ...(feed.toConfirm ?? [])]) {
    if (p.access === 'private' && str(p.id)) ids.add(str(p.id)!);
  }
  return ids;
}

export function toRows(feed: Feed): { stations: StationRow[]; evses: EvseRow[]; skipped: string[] } {
  const stations: StationRow[] = [];
  const evses: EvseRow[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  const hidden = privateIds(feed);
  for (const s of feed.sites) {
    const id = str(s.id);
    if (id && hidden.has(id)) continue;
    // A site without a sane id or coordinates cannot get a page or a link.
    if (!id || id.length > MAX_ID || !Number.isFinite(s.lat) || !Number.isFinite(s.lon) || seen.has(id)) {
      skipped.push(id ? id.slice(0, MAX_ID) : '(no id)');
      continue;
    }
    seen.add(id);
    stations.push({
      id,
      code: str(s.code, MAX_CODE),
      opc: str(s.operatorId, MAX_SHORT),
      operator: str(s.operator, MAX_NAME),
      // Many sites have no name in the NAP (most Continente ones); the OSM
      // name, when the feed has one, beats showing only the code. NAP wins
      // as soon as it publishes a name.
      name: str(s.name, MAX_NAME) ?? str(s.osm?.name, MAX_NAME),
      address: str(s.address, MAX_ADDRESS),
      municipality: str(s.city, MAX_NAME),
      region: str(s.region, MAX_SHORT),
      lat: s.lat,
      lon: s.lon,
      osm_ref: str(s.osm?.element, MAX_CODE),
      access: s.osm?.access === 'customers' ? 'customers' : null,
    });
    const points = new Set<string>();
    for (const p of s.points ?? []) {
      const pid = str(p.id);
      if (!pid || pid.length > MAX_ID || points.has(pid)) continue;
      points.add(pid);
      const evse = str(p.evse, MAX_CODE);
      evses.push({
        station_id: id,
        point_id: pid,
        evse_id: evse,
        evse_compact: compactEvse(evse),
        connector: str(p.connector, MAX_CODE),
        max_kw: typeof p.kw === 'number' && Number.isFinite(p.kw) ? p.kw : null,
        dc: p.dc ? 1 : 0,
      });
    }
  }
  return { stations, evses, skipped };
}

export interface FieldUpdate<T> {
  row: T;
  fields: (keyof T)[];
  reactivate: boolean;
}

export interface Diff {
  insertStations: StationRow[];
  updateStations: StationRow[];   // changed fields, or back from missing_from_nap
  stationUpdates?: FieldUpdate<StationRow>[];
  missingStations: string[];      // active NAP stations no longer in the feed
  hideStations: string[];         // private now, whatever their source: no page
  insertEvses: EvseRow[];
  updateEvses: EvseRow[];
  evseUpdates?: FieldUpdate<EvseRow>[];
  missingEvses: EvseRow[];
  conflicts: string[];            // feed ids that exist in D1 as rows of another source
}

// What a station may be when it turns private: a merged one is another's id.
const HIDEABLE: ReadonlySet<string> = new Set(['active', 'missing_from_nap', 'missing_from_osm', 'missing_from_list']);

const evseKey = (e: { station_id: string; point_id: string }) => `${e.station_id}\u0000${e.point_id}`;

function changedFields<T extends object>(a: T, b: T, fields: readonly (keyof T)[]): (keyof T)[] {
  return fields.filter((f) => (a[f] ?? null) !== (b[f] ?? null));
}

export function diff(
  feed: { stations: StationRow[]; evses: EvseRow[] },
  current: { stations: CurrentStation[]; evses: CurrentEvse[] },
  hidden: ReadonlySet<string> = new Set(),
): Diff {
  const d: Diff = {
    insertStations: [], updateStations: [], stationUpdates: [], missingStations: [], hideStations: [],
    insertEvses: [], updateEvses: [], evseUpdates: [], missingEvses: [], conflicts: [],
  };
  const cur = new Map(current.stations.map((s) => [s.id, s]));
  const inFeed = new Set<string>();
  for (const s of feed.stations) {
    inFeed.add(s.id);
    const c = cur.get(s.id);
    if (!c) d.insertStations.push(s);
    // This part of the import only owns NAP rows. A row of another source
    // with the same id is for a moderator, not for the import to overwrite.
    else if (c.source !== 'nap') d.conflicts.push(s.id);
    else {
      const fields = changedFields(s, c, STATION_FIELDS);
      const reactivate = c.status !== 'active';
      if (reactivate || fields.length > 0) {
        d.updateStations.push(s);
        d.stationUpdates!.push({ row: s, fields, reactivate });
      }
    }
  }
  for (const c of current.stations) {
    if (hidden.has(c.id)) {
      if (HIDEABLE.has(c.status) && c.source !== 'manual') d.hideStations.push(c.id);
    } else if (c.source === 'nap' && c.status === 'active' && !inFeed.has(c.id)) d.missingStations.push(c.id);
  }

  const conflicted = new Set(d.conflicts);
  const curE = new Map(current.evses.map((e) => [evseKey(e), e]));
  const inFeedE = new Set<string>();
  for (const e of feed.evses) {
    if (conflicted.has(e.station_id)) continue;
    const k = evseKey(e);
    inFeedE.add(k);
    const c = curE.get(k);
    if (!c) d.insertEvses.push(e);
    else {
      const fields = changedFields(e, c, EVSE_FIELDS);
      const reactivate = c.status !== 'active';
      if (reactivate || fields.length > 0) {
        d.updateEvses.push(e);
        d.evseUpdates!.push({ row: e, fields, reactivate });
      }
    }
  }
  for (const c of current.evses) {
    // The sockets of a private station stay as they were, for when it opens.
    if (c.status === 'active' && !inFeedE.has(evseKey(c)) && !conflicted.has(c.station_id) && !hidden.has(c.station_id)) {
      const owner = cur.get(c.station_id);
      if (!owner || owner.source === 'nap') d.missingEvses.push(c);
    }
  }
  return d;
}

export function sqlValue(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`sql: non-finite number ${v}`);
    return String(v);
  }
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (typeof v === 'string') return `'${v.replace(/\u0000/g, '').replace(/'/g, "''")}'`;
  throw new Error(`sql: unsupported value ${typeof v}`);
}

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

// D1 caps a statement at 100 KB: batch INSERTs by both row count and UTF-8 byte
// budget so long values or multi-byte UTF-8 text never exceed the limit.
const ROWS_PER_INSERT = 100;
export const MAX_INSERT_BYTES = 90_000;
const IDS_PER_UPDATE = 200;
const encoder = new TextEncoder();
export const utf8Bytes = (s: string) => encoder.encode(s).length;

// Rows of one INSERT, at most `n` rows and `max` UTF-8 bytes of values each
// (a single row over that goes on its own).
export function sized(values: string[], n: number, max: number): string[][] {
  const out: string[][] = [];
  let part: string[] = [];
  let size = 0;
  for (const v of values) {
    const b = utf8Bytes(v) + 4;
    if (part.length && (part.length >= n || size + b > max)) { out.push(part); part = []; size = 0; }
    part.push(v);
    size += b;
  }
  if (part.length) out.push(part);
  return out;
}

export function toSql(d: Diff, generatedAt: string): string[] {
  const at = sqlValue(generatedAt);
  const out: string[] = [];
  const row = (r: object, cols: readonly string[]) =>
    `(${cols.map((c) => sqlValue((r as Record<string, unknown>)[c])).join(', ')}, ${at})`;

  // New rows use batched upserts (ON CONFLICT keeps a rerun after a partial
  // failure safe). Existing rows emit targeted UPDATEs with only the columns
  // that actually changed, so non-FTS edits (e.g. lat/lon or status return)
  // never fire stations_fts_update or touch unrelated indexes.
  const upsert = (table: string, cols: readonly string[], key: string, fields: readonly string[], rows: object[]) => {
    const head = `INSERT INTO ${table} (${cols.join(', ')}, updated_at) VALUES\n  `;
    const tail = `\nON CONFLICT (${key}) DO UPDATE SET ${fields.map((f) => `${f} = excluded.${f}`).join(', ')}, ` +
      `status = 'active', updated_at = excluded.updated_at;`;
    const budget = Math.max(1024, MAX_INSERT_BYTES - utf8Bytes(head) - utf8Bytes(tail));
    for (const part of sized(rows.map((r) => row(r, cols)), ROWS_PER_INSERT, budget)) {
      out.push(`${head}${part.join(',\n  ')}${tail}`);
    }
  };
  const stationUpdates = d.stationUpdates
    ?? d.updateStations.map((r) => ({ row: r, fields: [...STATION_FIELDS], reactivate: true }));
  const evseUpdates = d.evseUpdates
    ?? d.updateEvses.map((r) => ({ row: r, fields: [...EVSE_FIELDS], reactivate: true }));
  // Stations before points: evses.station_id references stations.id.
  upsert('stations', STATION_COLUMNS, 'id', STATION_FIELDS, d.insertStations);
  for (const u of stationUpdates) {
    const sets = [
      ...u.fields.map((f) => `${String(f)} = ${sqlValue(u.row[f])}`),
      ...(u.reactivate ? [`status = 'active'`] : []),
      `updated_at = ${at}`,
    ];
    out.push(`UPDATE stations SET ${sets.join(', ')} WHERE id = ${sqlValue(u.row.id)} AND source = 'nap';`);
  }
  upsert('evses', EVSE_COLUMNS, 'station_id, point_id', EVSE_FIELDS, d.insertEvses);
  for (const u of evseUpdates) {
    const sets = [
      ...u.fields.map((f) => `${String(f)} = ${sqlValue(u.row[f])}`),
      ...(u.reactivate ? [`status = 'active'`] : []),
      `updated_at = ${at}`,
    ];
    out.push(`UPDATE evses SET ${sets.join(', ')} WHERE station_id = ${sqlValue(u.row.station_id)} AND point_id = ${sqlValue(u.row.point_id)};`);
  }

  for (const ids of chunks(d.missingStations, IDS_PER_UPDATE)) {
    out.push(`UPDATE stations SET status = 'missing_from_nap', updated_at = ${at} ` +
      `WHERE source = 'nap' AND status = 'active' AND id IN (${ids.map(sqlValue).join(', ')});`);
  }
  for (const ids of chunks(d.hideStations, IDS_PER_UPDATE)) {
    out.push(`UPDATE stations SET status = 'private', updated_at = ${at} ` +
      `WHERE status IN (${[...HIDEABLE].map(sqlValue).join(', ')}) AND id IN (${ids.map(sqlValue).join(', ')});`);
  }
  for (const e of d.missingEvses) {
    out.push(`UPDATE evses SET status = 'missing_from_nap', updated_at = ${at} ` +
      `WHERE station_id = ${sqlValue(e.station_id)} AND point_id = ${sqlValue(e.point_id)} AND status = 'active';`);
  }
  out.push(`INSERT INTO import_state (key, value) VALUES ('generated_at', ${at}) ` +
    `ON CONFLICT (key) DO UPDATE SET value = excluded.value;`);
  return out;
}

// Guard against a truncated or broken feed flagging the whole network as
// missing, or private: refuse when it would drop more than this share of
// active stations.
export const MAX_MISSING_SHARE = 0.05;

export function checkMissing(d: Diff, current: CurrentStation[]): string | null {
  const active = current.filter((s) => s.source === 'nap' && s.status === 'active').length;
  if (active === 0) return null;
  const nap = new Set(current.filter((s) => s.source === 'nap' && s.status === 'active').map((s) => s.id));
  const hide = d.hideStations.filter((id) => nap.has(id)).length;
  const share = (d.missingStations.length + hide) / active;
  return share > MAX_MISSING_SHARE
    ? `refusing: ${d.missingStations.length} of ${active} active stations would become missing_from_nap and ${hide} private ` +
      `(over ${MAX_MISSING_SHARE * 100}%). Check the feed; rerun with --allow-mass-missing if it is right.`
    : null;
}
