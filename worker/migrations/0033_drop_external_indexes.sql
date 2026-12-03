-- Photos that live elsewhere (0017) are gone: the NAP dashboard feed no
-- longer carries them and nothing here writes or reads them, so their two
-- indexes go. The columns external_ref, external_src and source_url stay,
-- unused: DROP COLUMN rewrites every row of photos, and origin keeps its
-- CHECK for the same reason.
DROP INDEX IF EXISTS photos_external_ref;
DROP INDEX IF EXISTS photos_external_station;
