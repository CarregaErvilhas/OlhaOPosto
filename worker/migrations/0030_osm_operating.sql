-- Stations in service that only OpenStreetMap has (Docs/arquitetura.md,
-- *Postos só no OSM*): the `operating` array of the NAP dashboard feed, beside
-- the stations under construction of `planned`. Both are source 'osm', with
-- the OSM element as id, no sockets and no static link, and both merge into
-- the NAP station when it shows up. Plain ADD COLUMNs: `source` and `status`
-- keep their CHECKs, so the STRICT table is not rebuilt.
--
--   lifecycle   on an OSM row: 'construction' | 'operating'.
--               On a NAP row: NULL, or 'operating' while it is missing from
--               the NAP and OSM still maps it as in service.
--   osm_stalls  the charge_point elements of an OSM row, space separated
--               (node/1 node/2): the NAP is often matched to one of them, not
--               to the site, and the merge looks at them too.
--   access      on an OSM row in service: 'yes', or 'customers' (a hotel, a
--               shop, Tesla Destination).
ALTER TABLE stations ADD COLUMN lifecycle TEXT CHECK (lifecycle IN ('construction', 'operating'));
ALTER TABLE stations ADD COLUMN osm_stalls TEXT;
ALTER TABLE stations ADD COLUMN access TEXT CHECK (access IN ('yes', 'customers'));

UPDATE stations SET lifecycle = 'construction' WHERE source = 'osm';
