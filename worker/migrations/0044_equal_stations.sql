-- Every station is treated the same, whatever its source (Docs/arquitetura.md,
-- *Um posto é um posto*). Only indexes: no table is rebuilt.

-- The filters by operator (/postos/sem-foto, /api/v1/stations) also take the
-- operator's name: a station from OpenStreetMap has one, but no NAP operator
-- id (opc). One row written per station with an operator, once (about 7000).
CREATE INDEX stations_operator ON stations (operator COLLATE NOCASE, id) WHERE operator IS NOT NULL;

-- A manual station a moderator kept can still turn up in the NAP or in OSM
-- later, so it is also a candidate on /admin/postos-fora-do-nap (src/aliases.ts).
-- Rebuilds a small partial index (a few hundred rows).
DROP INDEX stations_alert_candidates;
CREATE INDEX stations_alert_candidates ON stations (id)
  WHERE status = 'missing_from_nap'
     OR (source = 'osm' AND status IN ('active', 'missing_from_osm'))
     OR (source = 'manual' AND status = 'active' AND reviewed_at IS NOT NULL);
