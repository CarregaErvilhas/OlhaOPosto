-- Stations OpenStreetMap says were taken away (`removed:man_made`), from the
-- `removed` array of the NAP dashboard feed (Docs/arquitetura.md, *Postos
-- removidos do local*). 1 only on a station that already left its source
-- (status missing_from_nap or missing_from_osm); NULL on the rest. The import
-- sets and clears it (scripts/lib/removed.ts). An ADD COLUMN writes no row.
ALTER TABLE stations ADD COLUMN removed_on_osm INTEGER;
