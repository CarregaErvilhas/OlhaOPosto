-- Locations (Docs/arquitetura.md, *Locais*): the hubs and station areas of the
-- NAP dashboard network model (`hubs`, `stationAreas`), which decides them.
-- The id is the OSM element with the level's prefix: HUB-w42645796, EST-w1355046979.
--   level   hub | estacao
--   hub_id  a station area's hub, when it sits in one
--   floor   a station area's OSM level (-1)
--   address, municipality: an unnamed hub's (name NULL)
--   stalls  charging bays OSM maps there that the NAP does not publish
--   status  active | dissolved: a location the model drops is never deleted,
--           so its page and static link keep working.
CREATE TABLE locations (
  id           TEXT PRIMARY KEY,
  level        TEXT NOT NULL CHECK (level IN ('hub', 'estacao')),
  name         TEXT,
  kind         TEXT,
  osm_element  TEXT,
  hub_id       TEXT,
  floor        TEXT,
  address      TEXT,
  municipality TEXT,
  lat          REAL NOT NULL,
  lon          REAL NOT NULL,
  stalls       INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'dissolved')),
  updated_at   TEXT NOT NULL
) STRICT;
CREATE INDEX locations_hub ON locations (hub_id) WHERE hub_id IS NOT NULL;

-- Each station's place: location_id the level on top (the hub, else the
-- station area), area_id its station area (the zone inside a hub). Written by
-- the import only; plain columns, so a dissolved location changes nothing here.
ALTER TABLE stations ADD COLUMN location_id TEXT;
ALTER TABLE stations ADD COLUMN area_id TEXT;
CREATE INDEX stations_location ON stations (location_id) WHERE location_id IS NOT NULL;
CREATE INDEX stations_area ON stations (area_id) WHERE area_id IS NOT NULL;
