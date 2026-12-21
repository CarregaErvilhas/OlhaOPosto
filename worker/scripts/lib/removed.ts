// Pure part of the import of the feed's `removed` array: the chargers OSM says
// were taken away. It only marks stations that already left their source (the
// NAP or OSM); one still in it is never touched, whatever OSM says.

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
    const is = (el && (!el.codes?.length || !codes.length || codes.some((c) => el.codes!.includes(c))))
      || codes.some((c) => (byCode.get(c) ?? []).some((r) => distanceM(s.lat, s.lon, r.lat, r.lon) <= CODE_M));
    if (is && !marked) d.set.push(s.id);
    if (!is && marked) {
      d.clear.push(s.id);
      d.dropped++;
    }
  }
  return d;
}

// Against a cut `removed` array: refuse to lose over half of ten or more marks.
export function checkRemoved(d: RemovedDiff, stations: RemovableRow[]): string | null {
  const marked = stations.filter((s) => s.gone && s.removed_on_osm === 1).length;
  return marked >= 10 && d.dropped > marked / 2
    ? `refusing: ${d.dropped} of ${marked} stations would lose their removed-on-OSM mark. Check the feed; rerun with --allow-mass-missing if it is right.`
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
