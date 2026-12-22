// Pure part of the import of the feed's `removed` array: the chargers OSM says
// were taken away. It only marks stations that already left their source (the
// NAP or OSM); one still in it is never touched, whatever OSM says.

import { osmElement } from '../../src/merge.ts';
import { distanceM } from '../../src/types.ts';
import { sqlValue } from './stations.ts';

export interface FeedRemoved {
  osm?: { element?: string | null } | null;
  codes?: string[] | null;
  lat: number;
  lon: number;
}

// A station as this import leaves it. `gone`: it left its source and OSM does
// not have it in service.
export interface RemovableRow {
  id: string;
  code: string | null;
  codes: string | null;
  osm_ref: string | null;
  lat: number;
  lon: number;
  removed_on_osm: number | null;
  gone: boolean;
}

// `active`: in the NAP feed or in one of OSM's lists in this run, or merging.
// `left`: it leaves its source in this run. `inService`: gone from the NAP, but
// OSM has it in service.
export function removableRows(
  stations: (Omit<RemovableRow, 'gone'> & { source: string; status: string })[],
  run: { active: ReadonlySet<string>; left: ReadonlySet<string>; inService: ReadonlySet<string> },
): RemovableRow[] {
  return stations.filter((s) => s.source === 'nap' || s.source === 'osm').map((s) => ({
    ...s,
    gone: !run.active.has(s.id) && !run.inService.has(s.id)
      && (run.left.has(s.id) || s.status === 'missing_from_nap' || s.status === 'missing_from_osm'),
  }));
}

export interface RemovedDiff {
  set: string[];
  clear: string[];
  // Marks lost by a station that is still gone: OSM, or a broken feed.
  dropped: number;
}

// Two operators may use the same code (0001PL0003): by code, only this close.
const CODE_M = 500;

export function diffRemoved(removed: FeedRemoved[] | undefined, stations: RemovableRow[]): RemovedDiff {
  const d: RemovedDiff = { set: [], clear: [], dropped: 0 };
  const byElement = new Map<string, FeedRemoved>();
  const byCode = new Map<string, FeedRemoved[]>();
  for (const r of removed ?? []) {
    if (!r || !Number.isFinite(r.lat) || !Number.isFinite(r.lon)) continue;
    if (r.osm?.element) byElement.set(r.osm.element, r);
    for (const c of r.codes ?? []) byCode.set(c, [...(byCode.get(c) ?? []), r]);
  }
  for (const s of stations) {
    const marked = s.removed_on_osm === 1;
    if (!s.gone) {
      if (marked) d.clear.push(s.id);
      continue;
    }
    // Without the array (an older feed) nothing is known: the marks stay.
    if (removed === undefined) continue;
    const codes = [...new Set([s.code, ...(s.codes ?? '').split(' ')])].filter((c): c is string => !!c);
    const el = s.osm_ref ? byElement.get(s.osm_ref) : undefined;
    // The element counts only if the codes do not disagree, as in autoMerge.
    // A station from OSM is its element: no code to compare.
    const is = (el && (osmElement(s.id) === s.osm_ref || !el.codes?.length || !codes.length || codes.some((c) => el.codes!.includes(c))))
      || codes.some((c) => (byCode.get(c) ?? []).some((r) => distanceM(s.lat, s.lon, r.lat, r.lon) <= CODE_M));
    if (is && !marked) d.set.push(s.id);
    if (!is && marked) {
      d.clear.push(s.id);
      d.dropped++;
    }
  }
  return d;
}

// Against a cut `removed` array: over half of ten or more marks lost. The marks
// then stay as they are and the rest of the import goes on: they are only words
// on a page, not worth holding back the stations.
export function checkRemoved(d: RemovedDiff, stations: RemovableRow[]): string | null {
  const marked = stations.filter((s) => s.gone && s.removed_on_osm === 1).length;
  return marked >= 10 && d.dropped > marked / 2
    ? `${d.dropped} of ${marked} stations would lose their removed-on-OSM mark: marks left as they were. Check the feed; rerun with --force --allow-mass-missing if it is right.`
    : null;
}

const IDS_PER_UPDATE = 200;

export function removedSql(d: RemovedDiff, generatedAt: string): string[] {
  const out: string[] = [];
  for (const [ids, value] of [[d.set, '1'], [d.clear, 'NULL']] as const) {
    for (let i = 0; i < ids.length; i += IDS_PER_UPDATE) {
      out.push(`UPDATE stations SET removed_on_osm = ${value}, updated_at = ${sqlValue(generatedAt)} ` +
        `WHERE id IN (${ids.slice(i, i + IDS_PER_UPDATE).map(sqlValue).join(', ')});`);
    }
  }
  return out;
}
