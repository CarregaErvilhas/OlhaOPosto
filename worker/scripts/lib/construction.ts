// Pure part of the import of the stations the NAP does not have
// (Docs/arquitetura.md, *Postos em construção*, *Postos só no OSM* and *Postos
// por confirmar*): the `planned`, `operating` and `toConfirm` arrays of the
// feed -> rows -> diff against D1 -> SQL, and the merges into NAP stations. No
// I/O, like stations.ts.
//
// From `planned` only `lifecycle: "construction"` is imported: a planned site
// has nothing to photograph yet. `operating` are stations OSM maps as open and
// in service that the NAP does not publish. `toConfirm` are places that may have
// a charger: OSM elements (OSM-…), and leads from a community map (CNF-…, source
// 'lead'), which never merge on their own. The NAP rows come from
// stations.ts; this file only sets their `lifecycle` flag (missing from the
// NAP, still in service on OSM).

import { LEAD_ID, MERGE_SQL, autoMerge, osmElement, osmElements } from '../../src/merge.ts';
import { sqlValue } from './stations.ts';

export type Lifecycle = 'construction' | 'operating' | 'unconfirmed';
const LIFECYCLES: readonly Lifecycle[] = ['construction', 'operating', 'unconfirmed'];

export interface FeedPlanned {
  id: string;
  osm?: { element?: string | null; stalls?: string[] | null } | null;
  access?: string | null;   // yes (operating only), customers
  lifecycle?: string | null;
  codes?: string[] | null;
  name?: string | null;
  address?: string | null;
  operator?: string | null;
  city?: string | null;
  region?: string | null;   // CONT, MAD, AZO
  lat: number;
  lon: number;
  notes?: string[] | null;  // toConfirm only: what is written about it, third-party text
  near?: string | null;     // toConfirm only: the OSM element of works beside it
}

export interface ConstructionRow {
  id: string;            // OSM-w1551836005, CNF-7cc6e8869e
  source: 'osm' | 'lead';
  code: string | null;   // the first MOBI.E code, shown as the station's code
  codes: string | null;  // all of them, space separated
  operator: string | null;
  name: string | null;
  address: string | null;
  municipality: string | null;
  region: string | null;
  lat: number;
  lon: number;
  osm_ref: string | null;      // way/1551836005; none on a lead
  lifecycle: Lifecycle;
  osm_stalls: string | null;   // node/1 node/2: its charge_points
  access: string | null;       // customers; yes on operating only
  notes: string | null;        // unconfirmed only, one per line
  near_osm: string | null;     // unconfirmed only
}

// What D1 has, for the stations under construction and the NAP stations they
// may merge into.
export interface CurrentRow {
  id: string;
  source: string;
  status: string;
  code: string | null;
  codes: string | null;
  operator: string | null;
  name: string | null;
  address: string | null;
  municipality: string | null;
  region: string | null;
  lat: number;
  lon: number;
  osm_ref: string | null;
  lifecycle: string | null;
  osm_stalls: string | null;
  access: string | null;
  notes: string | null;
  near_osm: string | null;
}

export const CONSTRUCTION_FIELDS = [
  'code', 'codes', 'operator', 'name', 'address', 'municipality', 'region', 'lat', 'lon', 'osm_ref', 'lifecycle', 'osm_stalls', 'access', 'notes', 'near_osm',
] as const;
export const CONSTRUCTION_COLUMNS = ['id', 'source', ...CONSTRUCTION_FIELDS] as const;

const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : null;

// MOBI.E codes as the feed expands them (ALM-00114); anything else is dropped.
// MOBI- is part of the code: MOBI-FIG-00002 and FIG-00002 are two stations.
const CODE = /^(?:MOBI-)?[A-Z]{3}-\d{4,5}$/;
const ELEMENT = /^(node|way)\/\d+$/;

// Third-party text: each note on one line, no control characters, capped.
const MAX_NOTES = 5;
const MAX_NOTE = 500;
function notesOf(raw: unknown): string | null {
  if (!Array.isArray(raw)) return null;
  const notes = raw.filter((n): n is string => typeof n === 'string')
    .map((n) => [...n.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim()].slice(0, MAX_NOTE).join('')).filter(Boolean);
  return notes.length ? [...new Set(notes)].slice(0, MAX_NOTES).join('\n') : null;
}

// The entries of `planned`, `operating` and `toConfirm` together, in this
// order (of an id in two of them, the first counts): the same element may move
// from one to the other between two feeds (a site that opened), and keeps its id.
// `hidden`: the private ones (privateIds), left out.
export function toConstructionRows(planned: FeedPlanned[], hidden: ReadonlySet<string> = new Set()): ConstructionRow[] {
  const out: ConstructionRow[] = [];
  const seen = new Set<string>();
  for (const p of planned) {
    const id = str(p.id);
    if (!id || !LIFECYCLES.includes(p.lifecycle as Lifecycle) || seen.has(id) || hidden.has(id)) continue;
    // The id is the OSM element; one that does not say which is no use for
    // the merge, and a page with it could never be found again. A lead has no
    // element, and its id is stable too.
    const lead = p.lifecycle === 'unconfirmed' && LEAD_ID.test(id);
    const element = osmElement(id);
    if (!lead && !element) continue;
    if ((p.osm?.element && p.osm.element !== element)) continue;
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
    seen.add(id);
    const codes = [...new Set((p.codes ?? []).map((c) => (typeof c === 'string' ? c.trim().toUpperCase() : '')).filter((c) => CODE.test(c)))];
    const stalls = [...new Set((p.osm?.stalls ?? []).filter((e): e is string => typeof e === 'string' && ELEMENT.test(e) && e !== element))];
    const lifecycle = p.lifecycle as Lifecycle;
    const unconfirmed = lifecycle === 'unconfirmed';
    const access = p.access === 'customers' || (p.access === 'yes' && lifecycle === 'operating') ? p.access : null;
    out.push({
      id, source: lead ? 'lead' : 'osm', code: codes[0] ?? null, codes: codes.length ? codes.join(' ') : null,
      operator: str(p.operator), name: str(p.name), address: str(p.address), municipality: str(p.city), region: str(p.region),
      lat: p.lat, lon: p.lon, osm_ref: element, lifecycle, osm_stalls: stalls.length ? stalls.join(' ') : null, access,
      notes: unconfirmed ? notesOf(p.notes) : null,
      near_osm: unconfirmed && p.near && ELEMENT.test(p.near) ? p.near : null,
    });
  }
  return out;
}

export interface Merge {
  from: string;   // OSM-w…
  to: string;     // the NAP station, or the one from OSM that has it as a charge_point
}

export interface ConstructionDiff {
  upsert: ConstructionRow[];   // new, changed, or back from missing_from_osm or missing_from_list
  // The fields that changed, for those of `upsert` D1 already has: only these
  // are written, so a new note does not rebuild the search index.
  fields?: Map<string, (typeof CONSTRUCTION_FIELDS)[number][]>;
  missing: string[];           // active, no longer in the feed, not merging
  merges: Merge[];
  // NAP stations missing from the NAP that OSM still maps as in service: their
  // `lifecycle` becomes 'operating' (napInService) or goes back to NULL
  // (napCleared). Absent when the feed has no `operating` array.
  napInService?: string[];
  napCleared?: string[];
  // Private NAP stations the feed no longer hides, which the NAP no longer has and
  // OSM lists as in service: back, as gone from the NAP and in service on OSM.
  napReopened?: string[];
}

export interface NapRow {
  id: string;
  status: string;
  code: string | null;
  osm_ref: string | null;
  lifecycle?: string | null;
}

function changed(a: ConstructionRow, b: CurrentRow) {
  return CONSTRUCTION_FIELDS.filter((f) => (a[f] ?? null) !== (b[f] ?? null));
}

const ALL: ReadonlySet<Lifecycle> = new Set(LIFECYCLES);

// `rows` is null when the feed has none of the three arrays (an older
// feed): then nothing is added or marked missing, and only the merges run.
// `present`: the lifecycles whose array the feed has. A station whose array is
// absent is never marked missing (a feed from before `operating` existed).
// `nap` is every NAP station after this import (D1 updated with the feed).
export function diffConstruction(
  rows: ConstructionRow[] | null,
  current: CurrentRow[],
  nap: NapRow[],
  present: ReadonlySet<Lifecycle> = ALL,
  // station_aliases (old id -> new id): where a station merged or re-keyed
  // before went, so a merge into it lands where its redirect does.
  aliases: ReadonlyMap<string, string> = new Map(),
  // The ids the feed hides now (privateIds): never merged. One stored as private
  // that it no longer hides may be.
  hidden: ReadonlySet<string> = new Set(),
): ConstructionDiff {
  const d: ConstructionDiff = { upsert: [], missing: [], merges: [] };
  const index = (keep: (n: NapRow) => boolean) => {
    const m = new Map<string, NapRow[]>();
    for (const n of nap) if (keep(n) && n.osm_ref) m.set(n.osm_ref, [...(m.get(n.osm_ref) ?? []), n]);
    return m;
  };
  const byElement = index((n) => n.status === 'active');
  // The NAP stations a station from OSM matches by element: its own, or one of
  // its charge_points (most Continente NAP stations are matched to one).
  const hitsOf = (m: Map<string, NapRow[]>, c: { osm_ref: string | null; osm_stalls?: string | null }) =>
    [...new Set(osmElements(c).flatMap((e) => m.get(e) ?? []))];
  // The NAP station this one merges into on its own: exactly one matches by
  // element, and the codes agree. A shop whose charge_points are several NAP
  // stations is a moderator's call (src/aliases.ts suggests one), even when a
  // code would single one out: the photos may be of any of them.
  const target = (c: { osm_ref: string | null; codes: string | null; osm_stalls?: string | null }): string | null => {
    const hits = hitsOf(byElement, c);
    return hits.length === 1 && autoMerge(c, hits[0]) ? hits[0].id : null;
  };

  const cur = new Map(current.filter((c) => c.source === 'osm' || c.source === 'lead').map((c) => [c.id, c]));
  // What this feed says about a station, over what D1 stored: a charge_point
  // or code OSM no longer has must not merge it.
  const fresh = new Map((rows ?? []).map((r) => [r.id, r]));
  const merging = new Set<string>();
  // Each merge lands where its target's redirect goes (aliases stay one hop),
  // so content and redirect end at the same station. Not into itself (that
  // station already is the other one), and never into a place to confirm, as
  // this run leaves it: there may be nothing there (src/aliases.ts refuses it
  // too). A merge dropped here leaves its station as any other.
  const lifecycleOf = (id: string) => fresh.get(id)?.lifecycle ?? cur.get(id)?.lifecycle ?? nap.find((n) => n.id === id)?.lifecycle ?? null;
  const settle = () => {
    d.merges = d.merges.flatMap((m) => {
      const to = aliases.get(m.to) ?? m.to;
      if (to !== m.from && lifecycleOf(to) !== 'unconfirmed') return [{ from: m.from, to }];
      merging.delete(m.from);
      return [];
    });
  };
  // Every station from OSM in D1, also the ones the feed dropped: the NAP and
  // OSM change at their own pace, so the merge cannot wait to see both in the
  // same run.
  // A lead never merges on its own: a moderator decides (src/aliases.ts).
  for (const c of cur.values()) {
    // A private one only when the feed lists it again: not being hidden is no proof.
    if (c.status === 'merged' || hidden.has(c.id) || (c.status === 'private' && !fresh.has(c.id)) || c.source === 'lead') continue;
    const to = target(fresh.get(c.id) ?? c);
    if (to) {
      d.merges.push({ from: c.id, to });
      merging.add(c.id);
    }
  }
  if (rows === null) { settle(); return d; }

  // A station in service on OSM that is a NAP station gone from the NAP (same
  // element or charge_point, or one of its codes): no second page. The NAP
  // station keeps its photos and says OSM still has it in service.
  const reopenable = (n: NapRow) => n.status === 'private' && !hidden.has(n.id);
  const isGone = (n: NapRow) => n.status === 'missing_from_nap' || reopenable(n);
  const goneByElement = index(isGone);
  const goneByCode = new Map<string, NapRow[]>();
  for (const n of nap) {
    if (isGone(n) && n.code) goneByCode.set(n.code, [...(goneByCode.get(n.code) ?? []), n]);
  }
  const inService = new Set<string>();
  // Every such NAP station it may be: by element or charge_point (when the
  // codes agree, as in autoMerge), or by one of its codes. A private one only for
  // a station in service: nothing else says it opened.
  const goneTwins = (r: ConstructionRow): NapRow[] => {
    const codes = (r.codes ?? '').split(' ').filter(Boolean);
    const byElement = hitsOf(goneByElement, r).filter((n) => !codes.length || (n.code !== null && codes.includes(n.code)));
    return [...new Set([...byElement, ...codes.flatMap((c) => goneByCode.get(c) ?? [])])]
      .filter((n) => n.status !== 'private' || r.lifecycle === 'operating');
  };

  // Where a station with no page of its own goes: the active NAP station it is,
  // else the one gone from the NAP. Never the gone one when active ones match
  // too and none was picked: that is for the moderators.
  const napOf = (r: ConstructionRow, twins: NapRow[]): string | null =>
    target(r) ?? (twins.length === 1 && !hitsOf(byElement, r).length ? twins[0].id : null);

  const inFeed = new Set<string>();
  for (const r of rows) {
    inFeed.add(r.id);
    const c = cur.get(r.id);
    // One to confirm is the same case (many are old MOBI.E stations), but says
    // nothing about the NAP station being in service.
    const twins = r.source === 'osm' && r.lifecycle !== 'construction' ? goneTwins(r) : [];
    // Flagged all: OSM has a charger in service where each of them was.
    if (r.lifecycle === 'operating') for (const n of twins) inService.add(n.id);
    // A new one whose OSM element (or a charge_point's) an active NAP station
    // already carries is that station (the NAP wins; OSM is behind): leave it
    // out. Also when it matches several NAP stations, which no merge could
    // pick from. It has no photos to keep.
    if (!c && r.lifecycle === 'unconfirmed') {
      // Always a page: the postos site links to each one by its id. One that
      // is a NAP station, active or gone, goes in already merged into it, so
      // its id redirects there.
      d.upsert.push(r);
      const to = r.source === 'osm' ? napOf(r, twins) : null;
      if (to) d.merges.push({ from: r.id, to });
      continue;
    }
    if (!c) {
      if (!hitsOf(byElement, r).length && !twins.length) d.upsert.push(r);
      continue;
    }
    if (c.status === 'merged' || merging.has(c.id)) continue;
    // A stored one (built here, then opened) that is a NAP station gone from
    // the NAP: one page, the NAP one, with its photos and an alias. Only when
    // it is exactly one, and no active NAP station matches it too; several are
    // a moderator's call, like an active match (napOf).
    if (twins.length === 1 && !hitsOf(byElement, r).length) {
      d.merges.push({ from: c.id, to: twins[0].id });
      merging.add(c.id);
      continue;
    }
    const fields = changed(r, c);
    if (c.status !== 'active' || fields.length) {
      d.upsert.push(r);
      (d.fields ??= new Map()).set(r.id, fields);
    }
  }
  // One charge_point mapped on its own (OSM-n1) whose whole station is mapped
  // now (OSM-w9, with node/1 among its stalls): the same place under another
  // id, so it merges there, or into the NAP station that one is. Only when one
  // station has it; with several it is left for the moderators.
  const holders = new Map<string, ConstructionRow[]>();
  for (const r of rows) {
    for (const e of (r.osm_stalls ?? '').split(' ').filter(Boolean)) holders.set(e, [...(holders.get(e) ?? []), r]);
  }
  const mergedInto = new Map(d.merges.map((m) => [m.from, m.to]));
  const written = new Set(d.upsert.map((r) => r.id));
  // A station merged in an earlier run keeps its id here: its merge statements
  // follow the alias it left (mergeStatements). One the NAP has, left out of
  // D1, goes to that NAP station.
  const placeOf = (r: ConstructionRow): string | null => {
    if (mergedInto.has(r.id)) return mergedInto.get(r.id)!;
    if (cur.has(r.id) || written.has(r.id)) return r.id;
    return napOf(r, goneTwins(r));
  };
  // Never into a place to confirm, as a moderator's merge (src/aliases.ts):
  // there may be nothing there.
  const toConfirm = (r: ConstructionRow, to: string) =>
    to === r.id && r.lifecycle === 'unconfirmed' && cur.get(r.id)?.status !== 'merged';
  for (const c of cur.values()) {
    if (c.source !== 'osm' || c.status === 'merged' || hidden.has(c.id) || merging.has(c.id) || inFeed.has(c.id) || !c.osm_ref) continue;
    // Its array is missing from this feed: it may still be listed.
    if (c.status === 'active' && !present.has((c.lifecycle ?? 'construction') as Lifecycle)) continue;
    const held = holders.get(c.osm_ref) ?? [];
    const to = held.length === 1 ? placeOf(held[0]) : null;
    if (!to || toConfirm(held[0], to)) continue;
    d.merges.push({ from: c.id, to });
    merging.add(c.id);
  }
  settle();
  for (const c of cur.values()) {
    const listed = present.has((c.lifecycle ?? 'construction') as Lifecycle);
    if (c.status === 'active' && listed && !inFeed.has(c.id) && !merging.has(c.id)) d.missing.push(c.id);
  }
  if (present.has('operating')) {
    d.napReopened = nap.filter((n) => n.status === 'private' && inService.has(n.id)).map((n) => n.id).sort();
    d.napInService = [...inService].filter((id) => { const n = nap.find((x) => x.id === id); return n?.status !== 'private' && n?.lifecycle !== 'operating'; }).sort();
    d.napCleared = nap.filter((n) => n.lifecycle === 'operating' && !inService.has(n.id)).map((n) => n.id).sort();
  }
  return d;
}

function overHalf(d: ConstructionDiff, current: CurrentRow[], of: (c: CurrentRow) => boolean, name: string, hide: ReadonlySet<string>): string | null {
  const xs = current.filter((c) => (c.source === 'osm' || c.source === 'lead') && c.status === 'active' && of(c));
  const gone = new Set([...d.missing, ...hide]);
  const n = xs.filter((c) => gone.has(c.id)).length;
  return xs.length >= 10 && n > xs.length / 2 ? `${n} of ${xs.length} ${name}` : null;
}

// Guard against a broken `planned` or `operating` array marking every
// station from OSM as gone: refuse over half of a real set. Those to confirm
// have a guard of their own (checkToConfirm). The same for the NAP stations flagged as still in service on OSM
// (`flagged`, how many D1 has): a cut `operating` array would clear them all.
// `hide`: the stations this run turns private (`current` as D1 has them). From OSM
// they count as gone; a NAP one lost its flag for that, not to a cut array.
export function checkConstructionMissing(d: ConstructionDiff, current: CurrentRow[], flagged = 0, hide: ReadonlySet<string> = new Set()): string | null {
  const cleared = d.napCleared?.filter((id) => !hide.has(id)).length ?? 0;
  const what = overHalf(d, current, (c) => c.lifecycle !== 'unconfirmed', 'stations from OSM would become missing_from_osm or private', hide)
    ?? (flagged >= 10 && cleared > flagged / 2
      ? `${cleared} of ${flagged} NAP stations would lose their in-service-on-OSM flag`
      : null);
  return what ? `refusing: ${what}. Check the feed; rerun with --allow-mass-missing if it is right.` : null;
}

// The same guard for the places to confirm. They come from a map drawn by hand
// (its points can all get new ids at once) and may have nothing there: not
// worth holding back the stations. The caller leaves that list as it is
// (holdToConfirm) and imports the rest. The ones that turn private (`hide`) count
// as leaving, and are held with it.
export function checkToConfirm(d: ConstructionDiff, current: CurrentRow[], hide: ReadonlySet<string> = new Set()): string | null {
  const what = overHalf(d, current, (c) => c.lifecycle === 'unconfirmed', 'stations to confirm would leave the list', hide);
  return what ? `${what}: list left as it was. Check the feed; rerun with --force --allow-mass-missing if it is right.` : null;
}

// The diff with the list of places to confirm as D1 has it: none leaves, comes
// in, comes back or changes. A new one may be one that leaves, under another
// id, and one that is off the feed's list (`rows`) says nothing, so it does not
// merge either. One of the list that is built or opens still changes.
export function holdToConfirm(d: ConstructionDiff, current: CurrentRow[], rows: ConstructionRow[]): ConstructionDiff {
  const cur = new Map(current.map((c) => [c.id, c]));
  const inFeed = new Set(rows.map((r) => r.id));
  const off = (c: CurrentRow) => c.status === 'active' && c.lifecycle === 'unconfirmed' && !inFeed.has(c.id);
  return {
    ...d,
    upsert: d.upsert.filter((r) => r.lifecycle !== 'unconfirmed'),
    merges: d.merges.filter((m) => cur.has(m.from) && !off(cur.get(m.from)!)),
    missing: d.missing.filter((id) => cur.get(id)?.lifecycle !== 'unconfirmed'),
  };
}

const ROWS_PER_INSERT = 100;
// D1 refuses a statement over 100 KB: the notes of the places to confirm are
// long enough to reach it in fewer rows.
const MAX_INSERT_BYTES = 90_000;
const IDS_PER_UPDATE = 200;
const bytes = (s: string) => new TextEncoder().encode(s).length;

// Rows of one INSERT, at most `n` and `max` bytes of values each (a single row
// over that goes on its own).
function sized(values: string[], n: number, max: number): string[][] {
  const out: string[][] = [];
  let part: string[] = [];
  let size = 0;
  for (const v of values) {
    const b = bytes(v) + 4;
    if (part.length && (part.length >= n || size + b > max)) { out.push(part); part = []; size = 0; }
    part.push(v);
    size += b;
  }
  if (part.length) out.push(part);
  return out;
}

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

// Where a merge into `to` ends: a moderator, or this run, may have merged that
// one on since the import read D1, and the content must go where the redirect does.
const endOf = (to: string) => `COALESCE((SELECT new_id FROM station_aliases WHERE old_id = ${sqlValue(to)}), ${sqlValue(to)})`;

// MERGE_SQL with its ?n placeholders filled in, for the import's SQL file.
export function mergeStatements(m: Merge, at: string): string[] {
  const values = [sqlValue(m.from), endOf(m.to), 'NULL', sqlValue(at)];
  return MERGE_SQL.map((s) => s.replace(/\?([1-4])/g, (_, n: string) => values[Number(n) - 1]));
}

// After the NAP stations (the merges point at them).
export function constructionSql(d: ConstructionDiff, generatedAt: string): string[] {
  const at = sqlValue(generatedAt);
  const out: string[] = [];
  for (const r of d.upsert) {
    const fields = d.fields?.get(r.id);
    if (!fields) continue;
    const sets = [...fields.map((f) => `${f} = ${sqlValue(r[f])}`), `status = 'active'`, `updated_at = ${at}`];
    out.push(`UPDATE stations SET ${sets.join(', ')} WHERE id = ${sqlValue(r.id)} AND source = ${sqlValue(r.source)} AND status <> 'merged';`);
  }
  const values = d.upsert.filter((r) => !d.fields?.has(r.id))
    .map((r) => `(${CONSTRUCTION_COLUMNS.map((c) => sqlValue(r[c])).join(', ')}, 'active', ${at})`);
  for (const part of sized(values, ROWS_PER_INSERT, MAX_INSERT_BYTES)) {
    out.push(
      `INSERT INTO stations (${CONSTRUCTION_COLUMNS.join(', ')}, status, updated_at) VALUES\n  ` +
      part.join(',\n  ') +
      `\nON CONFLICT (id) DO UPDATE SET ${CONSTRUCTION_FIELDS.map((f) => `${f} = excluded.${f}`).join(', ')}, ` +
      `status = 'active', updated_at = excluded.updated_at\n` +
      // Never a row of another source, never one already merged.
      `WHERE stations.source = excluded.source AND stations.status <> 'merged';`,
    );
  }
  for (const ids of chunks(d.missing, IDS_PER_UPDATE)) {
    out.push(`UPDATE stations SET status = CASE source WHEN 'lead' THEN 'missing_from_list' ELSE 'missing_from_osm' END, updated_at = ${at} ` +
      `WHERE source IN ('osm', 'lead') AND status = 'active' AND id IN (${ids.map(sqlValue).join(', ')});`);
  }
  for (const ids of chunks(d.napInService ?? [], IDS_PER_UPDATE)) {
    out.push(`UPDATE stations SET lifecycle = 'operating', updated_at = ${at} ` +
      `WHERE source = 'nap' AND status = 'missing_from_nap' AND id IN (${ids.map(sqlValue).join(', ')});`);
  }
  for (const ids of chunks(d.napReopened ?? [], IDS_PER_UPDATE)) {
    out.push(`UPDATE stations SET status = 'missing_from_nap', lifecycle = 'operating', updated_at = ${at} ` +
      `WHERE source = 'nap' AND status = 'private' AND id IN (${ids.map(sqlValue).join(', ')});`);
  }
  for (const ids of chunks(d.napCleared ?? [], IDS_PER_UPDATE)) {
    out.push(`UPDATE stations SET lifecycle = NULL, updated_at = ${at} ` +
      `WHERE source = 'nap' AND lifecycle IS NOT NULL AND id IN (${ids.map(sqlValue).join(', ')});`);
  }
  for (const m of d.merges) {
    out.push(...mergeStatements(m, generatedAt).map((s) => `${s};`));
    // Aliases stay one hop, as in the Worker's re-key: a manual station merged
    // into an OSM one that now merges into the NAP follows it.
    // Only if this merge's redirect is the one D1 has: a moderator may have
    // merged the station elsewhere since the import read D1, and that stands.
    out.push(`UPDATE station_aliases SET new_id = ${endOf(m.to)} WHERE new_id = ${sqlValue(m.from)} ` +
      `AND EXISTS (SELECT 1 FROM station_aliases WHERE old_id = ${sqlValue(m.from)} AND new_id = ${endOf(m.to)});`);
  }
  return out;
}
