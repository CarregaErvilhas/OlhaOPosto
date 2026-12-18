-- Schema hardening: remove enum CHECK constraints from large tables so adding
-- new sources, statuses or categories never forces another table rebuild on D1,
-- drop legacy unused columns/tables, narrow sparse indexes to partial indexes,
-- and maintain an O(1) published-photo counter in import_state.
--
-- Tables rebuilt once here (preserve rowids on stations and locations so
-- stations_fts and locations_fts stay in step without an FTS rebuild):
--   stations   drop CHECKs on source, status, lifecycle, access; partial
--              indexes on osm_ref, code, municipality and opc
--   locations  drop CHECKs on level and status
--   evses      drop CHECK on status; partial index on evse_compact
--   photos     drop CHECKs on origin, status, refusal_reason, kind, part;
--              drop unused external_ref, external_src, source_url columns;
--              partial index on approved_at
--   review_queue  dropped (unused since proposals were retired in 0018)
--
-- Requires Workers Paid for deployment because the one-time rebuild rewrites
-- stations, locations, evses and photos (~150k-200k rows written, above D1
-- Free's 100k/day write cap). Pause the hourly station import during rollout.

PRAGMA defer_foreign_keys = true;

DROP TABLE IF EXISTS review_queue;

-- 1. stations ---------------------------------------------------------------
CREATE TABLE stations_copy AS SELECT
  rowid AS old_rowid, id, code, opc, operator, name, address, municipality, region, lat, lon,
  source, status, osm_ref, codes, updated_at, location_id, area_id, lifecycle, osm_stalls, access
FROM stations;
DROP TABLE stations;

CREATE TABLE stations (
  id           TEXT PRIMARY KEY,           -- NAP site id (EZC-AMD-00051), OSM element (OSM-w123), etc.
  code         TEXT,                       -- MOBI.E code: AMD-00051
  opc          TEXT,                       -- NAP operatorId: EZC3
  operator     TEXT,
  name         TEXT,
  address      TEXT,
  municipality TEXT,
  region       TEXT,                       -- CONT, AZO, MAD
  lat          REAL NOT NULL,
  lon          REAL NOT NULL,
  source       TEXT NOT NULL DEFAULT 'nap',
  -- Stations are never deleted: links and photos must keep working.
  status       TEXT NOT NULL DEFAULT 'active',
  osm_ref      TEXT,                       -- OSM element: node/123, way/123
  codes        TEXT,
  updated_at   TEXT NOT NULL,
  location_id  TEXT,
  area_id      TEXT,
  lifecycle    TEXT,
  osm_stalls   TEXT,
  access       TEXT
) STRICT;

INSERT INTO stations (
  rowid, id, code, opc, operator, name, address, municipality, region, lat, lon,
  source, status, osm_ref, codes, updated_at, location_id, area_id, lifecycle, osm_stalls, access
)
SELECT
  old_rowid, id, code, opc, operator, name, address, municipality, region, lat, lon,
  source, status, osm_ref, codes, updated_at, location_id, area_id, lifecycle, osm_stalls, access
FROM stations_copy;
DROP TABLE stations_copy;

CREATE INDEX stations_lat_lon ON stations (lat, lon);
CREATE INDEX stations_osm_ref ON stations (osm_ref) WHERE osm_ref IS NOT NULL;
CREATE INDEX stations_code ON stations (code) WHERE code IS NOT NULL;
CREATE INDEX stations_location ON stations (location_id) WHERE location_id IS NOT NULL;
CREATE INDEX stations_area ON stations (area_id) WHERE area_id IS NOT NULL;
CREATE INDEX stations_alert_candidates ON stations (id)
  WHERE status = 'missing_from_nap'
     OR (source = 'osm' AND status IN ('active', 'missing_from_osm'));
CREATE INDEX stations_municipality ON stations (municipality COLLATE NOCASE, id) WHERE municipality IS NOT NULL;
CREATE INDEX stations_opc ON stations (opc COLLATE NOCASE, id) WHERE opc IS NOT NULL;

INSERT INTO stations_fts (stations_fts) VALUES ('integrity-check');

CREATE TRIGGER stations_fts_insert AFTER INSERT ON stations BEGIN
  INSERT INTO stations_fts (rowid, id, code, name, address, municipality, operator, opc, codes, osm_ref, osm_stalls)
  VALUES (new.rowid, new.id, new.code, new.name, new.address, new.municipality, new.operator, new.opc, new.codes, new.osm_ref, new.osm_stalls);
END;

CREATE TRIGGER stations_fts_delete AFTER DELETE ON stations BEGIN
  INSERT INTO stations_fts (stations_fts, rowid, id, code, name, address, municipality, operator, opc, codes, osm_ref, osm_stalls)
  VALUES ('delete', old.rowid, old.id, old.code, old.name, old.address, old.municipality, old.operator, old.opc, old.codes, old.osm_ref, old.osm_stalls);
END;

CREATE TRIGGER stations_fts_update AFTER UPDATE OF id, code, name, address, municipality, operator, opc, codes, osm_ref, osm_stalls ON stations BEGIN
  INSERT INTO stations_fts (stations_fts, rowid, id, code, name, address, municipality, operator, opc, codes, osm_ref, osm_stalls)
  VALUES ('delete', old.rowid, old.id, old.code, old.name, old.address, old.municipality, old.operator, old.opc, old.codes, old.osm_ref, old.osm_stalls);
  INSERT INTO stations_fts (rowid, id, code, name, address, municipality, operator, opc, codes, osm_ref, osm_stalls)
  VALUES (new.rowid, new.id, new.code, new.name, new.address, new.municipality, new.operator, new.opc, new.codes, new.osm_ref, new.osm_stalls);
END;

-- 2. locations --------------------------------------------------------------
CREATE TABLE locations_copy AS SELECT
  rowid AS old_rowid, id, level, name, kind, osm_element, hub_id, floor,
  address, municipality, lat, lon, stalls, status, updated_at
FROM locations;
DROP TABLE locations;

CREATE TABLE locations (
  id           TEXT PRIMARY KEY,
  level        TEXT NOT NULL,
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
  status       TEXT NOT NULL DEFAULT 'active',
  updated_at   TEXT NOT NULL
) STRICT;

INSERT INTO locations (
  rowid, id, level, name, kind, osm_element, hub_id, floor,
  address, municipality, lat, lon, stalls, status, updated_at
)
SELECT
  old_rowid, id, level, name, kind, osm_element, hub_id, floor,
  address, municipality, lat, lon, stalls, status, updated_at
FROM locations_copy;
DROP TABLE locations_copy;

CREATE INDEX locations_hub ON locations (hub_id) WHERE hub_id IS NOT NULL;

INSERT INTO locations_fts (locations_fts) VALUES ('integrity-check');

CREATE TRIGGER locations_fts_insert AFTER INSERT ON locations BEGIN
  INSERT INTO locations_fts (rowid, id, name, address, municipality, osm_element)
  VALUES (new.rowid, new.id, new.name, new.address, new.municipality, new.osm_element);
END;

CREATE TRIGGER locations_fts_delete AFTER DELETE ON locations BEGIN
  INSERT INTO locations_fts (locations_fts, rowid, id, name, address, municipality, osm_element)
  VALUES ('delete', old.rowid, old.id, old.name, old.address, old.municipality, old.osm_element);
END;

CREATE TRIGGER locations_fts_update AFTER UPDATE OF id, name, address, municipality, osm_element ON locations BEGIN
  INSERT INTO locations_fts (locations_fts, rowid, id, name, address, municipality, osm_element)
  VALUES ('delete', old.rowid, old.id, old.name, old.address, old.municipality, old.osm_element);
  INSERT INTO locations_fts (rowid, id, name, address, municipality, osm_element)
  VALUES (new.rowid, new.id, new.name, new.address, new.municipality, new.osm_element);
END;

-- 3. evses ------------------------------------------------------------------
CREATE TABLE evses_copy AS SELECT
  station_id, point_id, evse_id, evse_compact, connector, max_kw, dc, status, updated_at
FROM evses;
DROP TABLE evses;

CREATE TABLE evses (
  station_id   TEXT NOT NULL REFERENCES stations (id),
  point_id     TEXT NOT NULL,              -- AMD-00051-1
  evse_id      TEXT,                       -- PT*EDP*E*LSB*90050*01
  evse_compact TEXT,                       -- PTEDPELSB9005001
  connector    TEXT,                       -- T2, CCS, CHADEMO...
  max_kw       REAL,
  dc           INTEGER NOT NULL CHECK (dc IN (0, 1)),
  status       TEXT NOT NULL DEFAULT 'active',
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (station_id, point_id)
) STRICT, WITHOUT ROWID;

INSERT INTO evses (
  station_id, point_id, evse_id, evse_compact, connector, max_kw, dc, status, updated_at
)
SELECT
  station_id, point_id, evse_id, evse_compact, connector, max_kw, dc, status, updated_at
FROM evses_copy;
DROP TABLE evses_copy;

CREATE INDEX evses_evse_compact ON evses (evse_compact) WHERE evse_compact IS NOT NULL;

-- 4. photos -----------------------------------------------------------------
CREATE TABLE photos_copy AS SELECT
  id, origin, station_id, evse_compact, uploader_id, panoramax_set, panoramax_id,
  taken_at, exif_lat, exif_lon, distance_m, license, credit, status,
  approved_by, approved_at, created_at, author_tag_old, refusal_reason,
  refusal_note, refused_by, site_tag_old, kind, location_id, part, full_sha256
FROM photos;
DROP TABLE photos;

CREATE TABLE photos (
  id             TEXT PRIMARY KEY,         -- random UUID, ours
  origin         TEXT NOT NULL DEFAULT 'olhaoposto',
  station_id     TEXT NOT NULL REFERENCES stations (id),
  evse_compact   TEXT,                     -- null: a photo of the station in general
  uploader_id    TEXT REFERENCES users (id),
  panoramax_set  TEXT,                     -- upload set: approval makes it public
  panoramax_id   TEXT,                     -- the picture inside it
  taken_at       TEXT,
  exif_lat       REAL,
  exif_lon       REAL,
  distance_m     INTEGER,                  -- from the EXIF GPS to the station
  license        TEXT NOT NULL DEFAULT 'CC-BY-SA-4.0',
  credit         TEXT,                     -- OSM name or pseudonym when sent
  status         TEXT NOT NULL,
  approved_by    TEXT REFERENCES users (id),
  approved_at    TEXT,
  created_at     TEXT NOT NULL,
  author_tag_old TEXT,
  refusal_reason TEXT,
  refusal_note   TEXT,
  refused_by     TEXT REFERENCES users (id),
  site_tag_old   TEXT,
  kind           TEXT NOT NULL DEFAULT 'photo',
  location_id    TEXT REFERENCES locations (id),
  part           TEXT,
  full_sha256    TEXT
);

INSERT INTO photos (
  id, origin, station_id, evse_compact, uploader_id, panoramax_set, panoramax_id,
  taken_at, exif_lat, exif_lon, distance_m, license, credit, status,
  approved_by, approved_at, created_at, author_tag_old, refusal_reason,
  refusal_note, refused_by, site_tag_old, kind, location_id, part, full_sha256
)
SELECT
  id, origin, station_id, evse_compact, uploader_id, panoramax_set, panoramax_id,
  taken_at, exif_lat, exif_lon, distance_m, license, credit, status,
  approved_by, approved_at, created_at, author_tag_old, refusal_reason,
  refusal_note, refused_by, site_tag_old, kind, location_id, part, full_sha256
FROM photos_copy;
DROP TABLE photos_copy;

CREATE INDEX photos_uploader_created ON photos (uploader_id, created_at);
CREATE INDEX photos_station ON photos (station_id, status);
CREATE INDEX photos_status_created ON photos (status, created_at);
CREATE INDEX photos_author_tag_old ON photos (created_at) WHERE author_tag_old IS NOT NULL;
CREATE INDEX photos_approved_at ON photos (approved_at) WHERE approved_at IS NOT NULL;
CREATE INDEX photos_site_tag_old ON photos (created_at) WHERE site_tag_old IS NOT NULL;
CREATE INDEX photos_location ON photos (location_id, status) WHERE location_id IS NOT NULL;
CREATE UNIQUE INDEX photos_full_sha256 ON photos (full_sha256)
  WHERE full_sha256 IS NOT NULL AND status IN ('uploading', 'pending', 'published', 'hidden');
CREATE INDEX photos_panoramax ON photos (panoramax_id) WHERE panoramax_id IS NOT NULL;
CREATE INDEX photos_recent ON photos (approved_at, id)
  WHERE status = 'published' AND origin = 'olhaoposto'
    AND kind <> 'plate' AND panoramax_id IS NOT NULL AND approved_at IS NOT NULL;

-- 5. O(1) counters and cron markers in import_state -------------------------
INSERT INTO import_state (key, value)
VALUES ('published_photos', CAST((SELECT COUNT(*) FROM photos WHERE status = 'published') AS TEXT))
ON CONFLICT (key) DO UPDATE SET value = excluded.value;

-- Run relocatePhotos once after deploy to catch any legacy misplaced photos,
-- then skip the scan until a move, merge, keep or location alias bumps this counter.
INSERT INTO import_state (key, value)
VALUES ('relocate_pending', '1')
ON CONFLICT (key) DO UPDATE SET value = excluded.value;

-- Monotonic export generation counter (bumped on takedown, relocation and
-- location alias) and sitemap dirty marker so stale snapshot builds never
-- overwrite an invalidation and failed sitemap deletes are retried.
INSERT INTO import_state (key, value) VALUES ('export_gen', '1')
ON CONFLICT (key) DO NOTHING;
INSERT INTO import_state (key, value) VALUES ('sitemap_dirty', '0')
ON CONFLICT (key) DO NOTHING;

CREATE TRIGGER photos_pub_count_insert AFTER INSERT ON photos WHEN new.status = 'published' BEGIN
  INSERT INTO import_state (key, value) VALUES ('published_photos', '1')
  ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT);
END;

CREATE TRIGGER photos_pub_count_delete AFTER DELETE ON photos WHEN old.status = 'published' BEGIN
  INSERT INTO import_state (key, value) VALUES ('published_photos', '0')
  ON CONFLICT (key) DO UPDATE SET value = CAST(MAX(0, CAST(value AS INTEGER) - 1) AS TEXT);
END;

CREATE TRIGGER photos_pub_count_update AFTER UPDATE OF status ON photos
WHEN old.status <> new.status AND (old.status = 'published' OR new.status = 'published') BEGIN
  INSERT INTO import_state (key, value)
  VALUES ('published_photos', CASE WHEN new.status = 'published' THEN '1' ELSE '0' END)
  ON CONFLICT (key) DO UPDATE SET value = CAST(
    MAX(0, CAST(value AS INTEGER) + CASE WHEN new.status = 'published' THEN 1 ELSE -1 END) AS TEXT
  );
END;
