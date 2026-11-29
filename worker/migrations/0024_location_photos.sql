-- Photos of a location (a hub or a station area, src/locations.ts): the
-- category «Local» (src/categories.ts). location_id says which location;
-- part says what of it: the overview (the only part that can be the
-- location's main photo, behind pictures.*/HUB-w….jpg), the entrance, or the
-- signs. station_id stays the station the person picked inside the location:
-- Panoramax gets its position, as for any photo.
--
-- Plain ADD COLUMN: SQLite adds them without rewriting the table, so no row
-- is written (D1 Free counts rows written, Docs/cloudflare.md).
ALTER TABLE photos ADD COLUMN location_id TEXT REFERENCES locations (id);
ALTER TABLE photos ADD COLUMN part TEXT CHECK (part IN ('overview', 'entrance', 'signs'));
-- The location page and the location's gallery: only the location photos.
CREATE INDEX photos_location ON photos (location_id, status) WHERE location_id IS NOT NULL;

-- A move into or out of a location (src/move.ts): the Panoramax tag
-- OlhaOPosto|location changes with it.
ALTER TABLE photo_moves ADD COLUMN from_location TEXT;
ALTER TABLE photo_moves ADD COLUMN to_location TEXT;
