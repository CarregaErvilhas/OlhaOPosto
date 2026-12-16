-- Places that may have a charger, to check on site (Docs/arquitetura.md,
-- *Postos por confirmar*): the `toConfirm` array of the NAP dashboard feed.
-- They are stations like any other, with lifecycle = 'unconfirmed'. Those from
-- OpenStreetMap keep source 'osm' and the element as id (OSM-n123). The others
-- are leads from a community map: source 'lead', id CNF- and ten hex digits,
-- status 'missing_from_list' once they leave the list.
--
-- Migration 0039 removed the CHECKs on `source`, `status` and `lifecycle`, so
-- nothing is rebuilt: two ADD COLUMNs write no row.
--
--   notes     what is written about it at its source, in Portuguese, one note
--             per line. Third-party text.
--   near_osm  the OSM element (way/123) of a site being built a few metres
--             away that may be this one: a hint for moderators.
ALTER TABLE stations ADD COLUMN notes    TEXT;
ALTER TABLE stations ADD COLUMN near_osm TEXT;

-- The leads are also candidates on /admin/postos-fora-do-nap (src/aliases.ts).
-- Rebuilds a small partial index (a few hundred rows).
DROP INDEX stations_alert_candidates;
CREATE INDEX stations_alert_candidates ON stations (id)
  WHERE status = 'missing_from_nap'
     OR (source = 'osm' AND status IN ('active', 'missing_from_osm'))
     OR (source = 'manual' AND status = 'active' AND reviewed_at IS NOT NULL)
     OR (source = 'lead' AND status IN ('active', 'missing_from_list'));
