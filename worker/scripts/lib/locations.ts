// Pure part of the locations import: the feed's `stationAreas` and `hubs`
// (the NAP dashboard decides them, Architecture Docs/hubs.md) -> rows of
// `locations` and the location of each station -> diff against D1 -> SQL.
// No I/O here (test/locations.test.ts).

import { sqlValue } from './stations.ts';

export interface FeedStationArea {
  id: string;                 // EST-w1355046979
  name?: string | null;
  osm?: { element?: string | null } | null;
  lat: number;
  lon: number;
  sites: string[];
  hub?: string | null;        // the hub it sits in, if any
  level?: string | null;      // OSM level (-1)
  stalls?: number;
}

export interface FeedHub {
  id: string;                 // HUB-w42645796
  name?: string | null;       // null: an unnamed place (a car park); address/city instead
  kind?: string | null;       // the OSM place kind: mall, services, retail…
  osm?: { element?: string | null } | null;
  lat: number;
  lon: number;
  sites: string[];
  stationAreas?: string[];
  address?: string | null;
  city?: string | null;
  stalls?: number;
}

export interface LocationRow {
  id: string;
  level: 'hub' | 'estacao';
  name: string | null;
  kind: string | null;
  osm_element: string | null;
  hub_id: string | null;
  floor: string | null;
  address: string | null;
  municipality: string | null;
  lat: number;
  lon: number;
  stalls: number;
}

export const LOCATION_COLUMNS = ['id', 'level', 'name', 'kind', 'osm_element', 'hub_id', 'floor', 'address',
  'municipality', 'lat', 'lon', 'stalls'] as const;

// Each station's place: `location_id` the level on top (the hub, else the
// station area), `area_id` its station area (the zone inside a hub).
export interface Membership {
  id: string;
  location_id: string | null;
  area_id: string | null;
}

export interface CurrentLocation extends LocationRow {
  status: string;
}

const ID = /^(HUB|EST)-[wr]\d+$/;

// null: the feed has no locations (older than them, or the dump was missing):
// nothing is read, written or dissolved. Schema 2 is the model since hubs were
// retired (Architecture Docs/hubs.md): it has no hubs, so with `stationAreas`
// every active hub is dissolved (`hubsRetired`), and a `hubs` key is ignored.
// 'invalid': it has them, but one has no finite coordinates or a stall count that isn't an integer: nothing is
// touched either, and the import leaves its generated_at marker unwritten so
// the next run tries the feed again (scripts/import-stations.ts).
export function toLocationRows(feed: { schema?: number; stationAreas?: FeedStationArea[]; hubs?: FeedHub[] }):
  { locations: LocationRow[]; members: Membership[]; hubsRetired: boolean } | null | 'invalid' {
  if (!Array.isArray(feed.stationAreas)) return null;
  const hubsRetired = feed.schema === 2;
  if (!hubsRetired && !Array.isArray(feed.hubs)) return null;
  const feedHubs = hubsRetired ? [] : feed.hubs!;
  const locations: LocationRow[] = [];
  const top = new Map<string, Membership>();
  const at = (sid: string) => {
    let m = top.get(sid);
    if (!m) top.set(sid, (m = { id: sid, location_id: null, area_id: null }));
    return m;
  };
  // Coordinates and stall counts go into pages as numbers, unescaped. A
  // location without finite ones can't be dropped alone (the diff would take
  // it as gone and dissolve it), so such a feed touches no location at all.
  const place = (l: { lat: unknown; lon: unknown; stalls?: unknown }) =>
    Number.isFinite(l.lat) && Number.isFinite(l.lon) && (l.stalls === undefined || l.stalls === null || Number.isInteger(l.stalls));
  if ([...feedHubs, ...feed.stationAreas].some((l) => l && ID.test(l.id) && !place(l))) return 'invalid';
  for (const h of feedHubs) {
    if (!ID.test(h.id) || !h.id.startsWith('HUB-')) continue;
    locations.push({
      id: h.id, level: 'hub', name: h.name ?? null, kind: h.kind ?? null, osm_element: h.osm?.element ?? null,
      hub_id: null, floor: null, address: h.address ?? null, municipality: h.city ?? null,
      lat: h.lat, lon: h.lon, stalls: h.stalls ?? 0,
    });
    for (const s of h.sites) at(s).location_id = h.id;
  }
  const hubs = new Set(locations.map((l) => l.id));
  for (const a of feed.stationAreas) {
    if (!ID.test(a.id) || !a.id.startsWith('EST-')) continue;
    const hub = a.hub && hubs.has(a.hub) ? a.hub : null;
    locations.push({
      id: a.id, level: 'estacao', name: a.name ?? null, kind: null, osm_element: a.osm?.element ?? null,
      hub_id: hub, floor: a.level ?? null, address: null, municipality: null,
      lat: a.lat, lon: a.lon, stalls: a.stalls ?? 0,
    });
    for (const s of a.sites) {
      const m = at(s);
      m.area_id = a.id;
      if (!m.location_id) m.location_id = a.id;
    }
  }
  return { locations, members: [...top.values()], hubsRetired };
}

export interface LocationUpdate {
  row: LocationRow;
  fields: (keyof LocationRow)[];
  reactivate: boolean;
}

export interface LocationDiff {
  upsert: LocationRow[];      // new, changed, or back after being dissolved
  inserts?: LocationRow[];    // brand-new locations
  updates?: LocationUpdate[]; // existing locations with only changed columns
  dissolved: string[];        // active in D1, gone from the feed
  members: Membership[];      // stations whose location or area changed (null: left it)
  // The locations that took over each dissolved one: the new location of
  // each station that was in it. Only known now: after this run the stations
  // point at their new location.
  successors: { location_id: string; successor_id: string }[];
  revived: string[];          // dissolved in D1, back in the feed: their successors go
  // One line per location this run changes, for the moderators' list
  // (location_changes): the strongest change of each.
  changes: { location_id: string; change: LocationChange }[];
}

export type LocationChange = 'new' | 'revived' | 'dissolved' | 'changed' | 'stations';


export function diffLocations(
  rows: { locations: LocationRow[]; members: Membership[] },
  current: CurrentLocation[],
  currentMembers: Membership[],
  stationIds: ReadonlySet<string>,
): LocationDiff {
  const cur = new Map(current.map((c) => [c.id, c]));
  const inserts: LocationRow[] = [];
  const updates: LocationUpdate[] = [];
  const upsert: LocationRow[] = [];
  const updatable = LOCATION_COLUMNS.filter((k) => k !== 'id');
  for (const r of rows.locations) {
    const c = cur.get(r.id);
    if (!c) {
      inserts.push(r);
      upsert.push(r);
      continue;
    }
    const fields = updatable.filter((k) => (r[k] ?? null) !== (c[k] ?? null));
    const reactivate = c.status !== 'active';
    if (reactivate || fields.length > 0) {
      updates.push({ row: r, fields, reactivate });
      upsert.push(r);
    }
  }
  const inFeed = new Set(rows.locations.map((r) => r.id));
  const dissolved = current.filter((c) => c.status === 'active' && !inFeed.has(c.id)).map((c) => c.id);

  const want = new Map(rows.members.filter((m) => stationIds.has(m.id)).map((m) => [m.id, m]));
  const had = new Map(currentMembers.map((c) => [c.id, c]));
  const members: Membership[] = [];
  for (const m of want.values()) {
    const c = had.get(m.id);
    if (!c || c.location_id !== m.location_id || c.area_id !== m.area_id) members.push(m);
  }
  // A station that had a location and no longer has one.
  for (const c of currentMembers) {
    if ((c.location_id || c.area_id) && !want.has(c.id)) members.push({ id: c.id, location_id: null, area_id: null });
  }
  const gone = new Set(dissolved);
  const successors = new Map<string, { location_id: string; successor_id: string }>();
  // A station area's successor is the station's new area when it has one (a
  // redrawn area inside a hub), else its location; a hub's, the location.
  for (const c of currentMembers) {
    const w = want.get(c.id);
    if (!w?.location_id) continue;
    // The area pair last: a station area that was the location wins as an area.
    const pairs = new Map<string | null, string | null>([[c.location_id, w.location_id], [c.area_id, w.area_id ?? w.location_id]]);
    for (const [old, next] of pairs) {
      if (old && next && gone.has(old) && old !== next) successors.set(`${old} ${next}`, { location_id: old, successor_id: next });
    }
  }
  const revived = upsert.filter((r) => cur.get(r.id)?.status === 'dissolved').map((r) => r.id);
  const changes = new Map<string, LocationChange>();
  for (const r of upsert) changes.set(r.id, !cur.has(r.id) ? 'new' : cur.get(r.id)!.status === 'dissolved' ? 'revived' : 'changed');
  for (const id of dissolved) changes.set(id, 'dissolved');
  // Stations that joined or left a location the run does not otherwise touch.
  for (const m of members) {
    const c = had.get(m.id);
    for (const id of [m.location_id, m.area_id, c?.location_id, c?.area_id]) {
      if (id && !changes.has(id)) changes.set(id, 'stations');
    }
  }
  return {
    upsert, inserts, updates, dissolved, members, successors: [...successors.values()], revived,
    changes: [...changes].map(([location_id, change]) => ({ location_id, change })),
  };
}

// A broken model dissolving most locations at once is refused, like the
// stations' missing_from_nap guard. Each level on its own too: a model built
// without the OSM places loses every hub, 199 of some 1 600 locations, under
// the share of the whole but all of one level. A schema 2 feed retired them
// on purpose: only the hubs' own check is skipped then.
export const MAX_DISSOLVED_SHARE = 0.2;
const MIN_ACTIVE = 20;

export function checkDissolved(d: LocationDiff, current: CurrentLocation[], hubsRetired = false): string | null {
  const gone = new Set(d.dissolved);
  const groups: [string, CurrentLocation[]][] = [
    ['locations', current],
    ...(hubsRetired ? [] : [['hubs', current.filter((c) => c.level === 'hub')] as [string, CurrentLocation[]]]),
    ['station areas', current.filter((c) => c.level === 'estacao')],
  ];
  for (const [what, rows] of groups) {
    const active = rows.filter((c) => c.status === 'active');
    if (active.length < MIN_ACTIVE) continue;
    const n = active.filter((c) => gone.has(c.id)).length;
    if (n / active.length > MAX_DISSOLVED_SHARE) {
      return `refusing: ${n} of ${active.length} active ${what} would be dissolved ` +
        `(over ${MAX_DISSOLVED_SHARE * 100}%). Check the feed; rerun with --allow-mass-missing if it is right.`;
    }
  }
  return null;
}

const ROWS_PER_INSERT = 100;
export const CHANGES_DAYS = 30;
const daysBefore = (iso: string, days: number) => new Date(Date.parse(iso) - days * 86_400_000).toISOString();

export function locationsSql(d: LocationDiff, generatedAt: string): string[] {
  const at = sqlValue(generatedAt);
  const out: string[] = [];
  // Hubs first: a station area's hub_id references its hub. New rows use
  // batched upserts; existing rows emit targeted UPDATEs so non-FTS changes
  // (e.g. lat/lon, stalls, status) do not fire locations_fts_update.
  const byLevel = (a: LocationRow, b: LocationRow) => (a.level === b.level ? 0 : a.level === 'hub' ? -1 : 1);
  const newRows = [...(d.inserts ?? d.upsert)].sort(byLevel);
  for (let i = 0; i < newRows.length; i += ROWS_PER_INSERT) {
    const part = newRows.slice(i, i + ROWS_PER_INSERT);
    out.push(
      `INSERT INTO locations (${LOCATION_COLUMNS.join(', ')}, status, updated_at) VALUES\n  ` +
      part.map((r) => `(${LOCATION_COLUMNS.map((c) => sqlValue(r[c])).join(', ')}, 'active', ${at})`).join(',\n  ') +
      `\nON CONFLICT (id) DO UPDATE SET ${LOCATION_COLUMNS.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ')}, ` +
      `status = 'active', updated_at = excluded.updated_at;`,
    );
  }
  const updatedRows = [...(d.updates ?? [])].sort((a, b) => byLevel(a.row, b.row));
  for (const u of updatedRows) {
    const sets = [
      ...u.fields.map((f) => `${String(f)} = ${sqlValue(u.row[f])}`),
      ...(u.reactivate ? [`status = 'active'`] : []),
      `updated_at = ${at}`,
    ];
    out.push(`UPDATE locations SET ${sets.join(', ')} WHERE id = ${sqlValue(u.row.id)};`);
  }
  for (const m of d.members) {
    out.push(`UPDATE stations SET location_id = ${sqlValue(m.location_id)}, area_id = ${sqlValue(m.area_id)} ` +
      `WHERE id = ${sqlValue(m.id)};`);
  }
  // Never deleted: the static link and the page keep working.
  for (const id of d.dissolved) {
    out.push(`UPDATE locations SET status = 'dissolved', updated_at = ${at} WHERE id = ${sqlValue(id)} AND status = 'active';`);
  }
  if (d.revived.length) {
    out.push(`DELETE FROM location_successors WHERE location_id IN (${d.revived.map(sqlValue).join(', ')});`);
    out.push(`DELETE FROM location_aliases WHERE old_id IN (${d.revived.map(sqlValue).join(', ')});`);
  }
  for (let i = 0; i < d.successors.length; i += ROWS_PER_INSERT) {
    out.push(
      'INSERT OR IGNORE INTO location_successors (location_id, successor_id) VALUES\n  ' +
      d.successors.slice(i, i + ROWS_PER_INSERT).map((r) => `(${sqlValue(r.location_id)}, ${sqlValue(r.successor_id)})`).join(',\n  ') + ';',
    );
  }
  // The moderators' list keeps CHANGES_DAYS: older lines go when a run has
  // something to write (an unchanged run writes nothing at all).
  if (d.changes.length) {
    out.push(`DELETE FROM location_changes WHERE changed_at < ${sqlValue(daysBefore(generatedAt, CHANGES_DAYS))};`);
  }
  for (let i = 0; i < d.changes.length; i += ROWS_PER_INSERT) {
    out.push(
      'INSERT OR REPLACE INTO location_changes (changed_at, location_id, change) VALUES\n  ' +
      d.changes.slice(i, i + ROWS_PER_INSERT).map((r) => `(${at}, ${sqlValue(r.location_id)}, ${sqlValue(r.change)})`).join(',\n  ') + ';',
    );
  }
  return out;
}
