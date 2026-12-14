-- Stations added by hand (Docs/arquitetura.md, *Postos adicionados
-- manualmente*): someone looked for a station on the site, did not find it,
-- and placed it on the map with a name (and a reference when they had one).
-- The id is ours, MAN-XXXXXXXX, never a NAP or OSM one. Its photos are normal
-- photos (they can be sent right away), and a moderator later keeps it,
-- rejects it or merges it into the NAP/OSM station that shows up.
--
-- Migration 0039 already removed the enum CHECK constraints on `stations`
-- (`source`, `status`, `lifecycle`, `access`), so adding `source = 'manual'`
-- and `status = 'rejected'` no longer requires rebuilding `stations`.
-- Only four additive columns and two partial indexes are needed (0 rows
-- written on deploy, since no manual rows exist yet):
--   added_by     the user who added a manual station
--   added_at     when (the daily cap counts by it; updated_at changes)
--   reviewed_by  the moderator who kept it (merged and rejected also set it)
--   reviewed_at  when: a manual station is in the queue while it is active
--                and reviewed_at is NULL
--
-- A Worker rollback after manual rows exist is not safe: the previous Worker
-- has no manual-review rule (a nearby trusted upload could publish there, and
-- the page of a pending one is indexed). Roll forward, or stop uploads to
-- MAN-… ids first.

ALTER TABLE stations ADD COLUMN added_by    TEXT;
ALTER TABLE stations ADD COLUMN added_at    TEXT;
ALTER TABLE stations ADD COLUMN reviewed_by TEXT;
ALTER TABLE stations ADD COLUMN reviewed_at TEXT;

-- The manual-stations queue (src/manualqueue.ts), in the order it lists them.
-- Partial: only the manual stations waiting for a moderator have a row.
CREATE INDEX stations_manual_pending ON stations (added_at, id)
  WHERE source = 'manual' AND status = 'active' AND reviewed_at IS NULL;

-- The daily cap of added stations (src/addstation.ts), per person and day.
CREATE INDEX stations_manual_added ON stations (added_by, added_at)
  WHERE source = 'manual' AND added_by IS NOT NULL;
