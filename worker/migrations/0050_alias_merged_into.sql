-- Where a merge sent a station or a location, as the moderator decided it.
-- new_id is for routing and changes: aliases stay one hop, so A→B and then
-- B→C rewrites A→C (src/aliases.ts, src/locationaliases.ts). The decisions
-- history (src/decisions.ts) reads merged_into, which no later merge touches.
--
-- No backfill: an older row's new_id may have been rewritten already, so the
-- original is lost; the history falls back to new_id for those. Adding a
-- column writes no rows.
ALTER TABLE station_aliases ADD COLUMN merged_into TEXT;
ALTER TABLE location_aliases ADD COLUMN merged_into TEXT;
