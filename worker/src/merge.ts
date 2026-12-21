// Merging a station into the one it became (Docs/arquitetura.md, *Postos em
// construção*): one from OSM (OSM-w123) or added by hand (MAN-…) into the NAP
// station that showed up, one added by hand into one from OSM, a lead (CNF-…)
// into any of those, or a NAP
// station whose code changed (re-key). The same statements run in the hourly
// import (scripts/lib/construction.ts, as SQL text) and in the Worker when a
// moderator does it by hand (src/aliases.ts), so all do exactly the same thing.
//
// ?1 the old station, ?2 the new one, ?3 who (NULL for the import), ?4 when.
// The old station's own static link stays where it is, with its last photo:
// the link never changes. The cron publishes a main for the new station, if it
// has none, from the photos that moved (src/construction.ts).

// The socket a moved comment or check-in is about, when the new station has it:
// the same point id, or else the one socket there with the same EVSE code (a
// new station code renames every point id). Otherwise NULL, the station in
// general. `table` is the one being updated.
const movedPoint = (table: string) => `CASE
       WHEN point_id IS NULL OR point_id IN (SELECT point_id FROM evses WHERE station_id = ?2) THEN point_id
       ELSE (SELECT CASE WHEN COUNT(*) = 1 THEN MIN(n.point_id) END
               FROM evses o CROSS JOIN evses n ON n.station_id = ?2 AND n.evse_compact = o.evse_compact
              WHERE o.station_id = ?1 AND o.point_id = ${table}.point_id) END`;

export const MERGE_SQL: readonly string[] = [
  // The old page and API answer 301 from now on.
  // merged_into keeps ?2 for the history when a later merge moves new_id on.
  `INSERT INTO station_aliases (old_id, new_id, created_by, created_at, merged_into) VALUES (?1, ?2, ?3, ?4, ?2)
     ON CONFLICT (old_id) DO NOTHING`,
  // Our photos on Panoramax still carry OlhaOPosto|site=<old id>: the cron
  // swaps the tag and clears site_tag_old.
  // A socket photo keeps its socket only if the new station has that socket;
  // otherwise it becomes a photo of the station in general, so the row never
  // names a station and a socket of another one.
  `UPDATE photos SET
     site_tag_old = CASE WHEN origin = 'olhaoposto' AND panoramax_id IS NOT NULL
                         THEN COALESCE(site_tag_old, station_id) ELSE site_tag_old END,
     evse_compact = CASE WHEN evse_compact IS NULL
                           OR evse_compact IN (SELECT evse_compact FROM evses WHERE station_id = ?2)
                         THEN evse_compact ELSE NULL END,
     station_id = ?2
   WHERE station_id = ?1`,
  // Their gallery on Panoramax (src/galleries.ts) goes with them when the NAP
  // station has none; otherwise the cron moves each photo into the NAP
  // station's gallery (src/relocate.ts).
  `UPDATE galleries SET ref = ?2 WHERE kind = 'station' AND ref = ?1
     AND NOT EXISTS (SELECT 1 FROM galleries g WHERE g.kind = 'station' AND g.ref = ?2)`,
  // Comments follow (src/comments.ts).
  `UPDATE comments SET point_id = ${movedPoint('comments')}, station_id = ?2 WHERE station_id = ?1`,
  // Ratings and check-ins follow (src/feedback.ts).
  // Ratings keep the target station's score if the same user rated both.
  `INSERT INTO station_ratings (station_id, user_id, stars, updated_at)
     SELECT ?2, user_id, stars, updated_at FROM station_ratings WHERE station_id = ?1
     ON CONFLICT (station_id, user_id) DO NOTHING`,
  `DELETE FROM station_ratings WHERE station_id = ?1`,
  `UPDATE station_checkins SET point_id = ${movedPoint('station_checkins')}, station_id = ?2 WHERE station_id = ?1`,
  // A re-key by hand of a NAP station can also carry main photos. A socket the
  // NAP station keeps under the same code keeps its main (src/data.ts matches
  // the socket's selection by station). The target is the key, so there is
  // never a second row to clash with; the old station's own target and its
  // other sockets keep their static links where they are.
  `UPDATE selections SET station_id = ?2 WHERE station_id = ?1
     AND target IN (SELECT evse_compact FROM evses WHERE station_id = ?2)`,
  // A manual station merged into its NAP/OSM station is done too (and records
  // who reviewed it and when); a NAP station re-keyed by hand keeps its status.
  `UPDATE stations
      SET status = 'merged',
          reviewed_by = CASE WHEN source = 'manual' THEN COALESCE(reviewed_by, ?3) ELSE reviewed_by END,
          reviewed_at = CASE WHEN source = 'manual' THEN COALESCE(reviewed_at, ?4) ELSE reviewed_at END,
          updated_at = ?4
    WHERE id = ?1 AND source IN ('osm', 'manual', 'lead')`,
  // Signal the 6-hour cron (src/relocate.ts) to check whether merged photos
  // need to move into the target station's gallery.
  `INSERT INTO import_state (key, value) VALUES ('relocate_pending', '1')
     ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`,
];

// The values one statement of MERGE_SQL takes: up to its highest ?n (SQLite
// counts parameters that way, and refuses extra ones).
export function mergeBinds(sql: string, values: readonly unknown[]): unknown[] {
  const top = Math.max(0, ...[...sql.matchAll(/\?(\d)/g)].map((m) => Number(m[1])));
  return values.slice(0, top);
}

// A lead from a community map (Docs/arquitetura.md, *Postos por confirmar*).
export const LEAD_ID = /^CNF-[0-9a-f]{10}$/;

// The OSM element of a station under construction from its id, in the form
// the NAP stations carry it (osm.element): OSM-w123 -> way/123.
export function osmElement(id: string): string | null {
  const m = /^OSM-([nw])(\d+)$/.exec(id);
  return m ? `${m[1] === 'n' ? 'node' : 'way'}/${m[2]}` : null;
}

// The OSM elements a station from OSM answers to: its own and its
// charge_points' (osm_stalls), which is where the NAP is often matched.
export function osmElements(s: { osm_ref: string | null; osm_stalls?: string | null }): string[] {
  return [...(s.osm_ref ? [s.osm_ref] : []), ...(s.osm_stalls ?? '').split(' ').filter(Boolean)];
}

// May the station from OSM merge on its own into this NAP station? The NAP
// station is matched to its OSM element or one of its charge_points, and the
// codes agree: the NAP code is one of the codes the OSM tags carried, or there
// were none to compare.
export function autoMerge(
  construction: { osm_ref: string | null; codes: string | null; osm_stalls?: string | null },
  nap: { osm_ref: string | null; code: string | null },
): boolean {
  if (!nap.osm_ref || !osmElements(construction).includes(nap.osm_ref)) return false;
  const codes = (construction.codes ?? '').split(' ').filter(Boolean);
  return codes.length === 0 || (nap.code !== null && codes.includes(nap.code));
}
