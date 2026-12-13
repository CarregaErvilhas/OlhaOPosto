-- Stations added by hand (Docs/arquitetura.md, *Postos adicionados
-- manualmente*): someone looked for a station on the site, did not find it,
-- and placed it on the map with a name (and a reference when they had one).
-- The id is ours, MAN-XXXXXXXX, never a NAP or OSM one. Its photos are normal
-- photos (they can be sent right away), and a moderator later keeps it,
-- rejects it or merges it into the NAP/OSM station that shows up.
--
-- `source` and `status` are CHECKs on a STRICT table, so adding values means
-- rebuilding `stations` (as 0018 did):
--   source  nap | osm | manual
--   status  active | missing_from_nap | missing_from_osm | merged | rejected
--           (a rejected manual station keeps its row for its photos, but has
--           no public page: isPublic only accepts the first three)
-- and four columns come with it:
--   added_by     the user who added a manual station
--   added_at     when (the daily cap counts by it; updated_at changes)
--   reviewed_by  the moderator who kept it (merged and rejected also set it)
--   reviewed_at  when: a manual station is in the queue while it is active
--                and reviewed_at is NULL
--
-- evses, photos, selections, station_aliases, comments and review_queue point
-- at stations (id): the foreign keys are checked at the end of the migration,
-- not while the old table is gone. rowid is kept: the search index uses it.
--
-- Rows written once, at deploy: every station row is copied with its index
-- entries (ten, most of them partial). At the NAP's ~9k stations that is a
-- large part of a day of the D1 Free write quota (100k), so deploy on a quiet
-- day. stations_fts is NOT rebuilt: the rowids and every indexed column come
-- back exactly the same, so its index still matches the content table (the
-- integrity check at the end proves it); only its triggers are recreated.
--
-- A Worker rollback after manual rows exist is not safe: the previous Worker
-- has no manual-review rule (a nearby trusted upload could publish there, and
-- the page of a pending one is indexed). Roll forward, or stop uploads to
-- MAN-… ids first.
PRAGMA defer_foreign_keys = true;

CREATE TABLE stations_copy AS SELECT
  rowid AS old_rowid, id, code, opc, operator, name, address, municipality, region, lat, lon,
  source, status, osm_ref, codes, updated_at, location_id, area_id, lifecycle, osm_stalls, access
FROM stations;
DROP TABLE stations;

CREATE TABLE stations (
  id           TEXT PRIMARY KEY,           -- NAP site id (EZC-AMD-00051), OSM element (OSM-w123) or MAN-XXXXXXXX
  code         TEXT,                       -- MOBI.E code: AMD-00051
  opc          TEXT,                       -- NAP operatorId: EZC3
  operator     TEXT,
  name         TEXT,
  address      TEXT,
  municipality TEXT,
  region       TEXT,                       -- CONT, AZO, MAD
  lat          REAL NOT NULL,
  lon          REAL NOT NULL,
  source       TEXT NOT NULL DEFAULT 'nap'
               CHECK (source IN ('nap', 'osm', 'manual')),
  -- Stations are never deleted: links and photos must keep working.
  status       TEXT NOT NULL DEFAULT 'active'
               CHECK (status IN ('active', 'missing_from_nap', 'missing_from_osm', 'merged', 'rejected')),
  osm_ref      TEXT,                       -- OSM element: node/123, way/123
  codes        TEXT,
  updated_at   TEXT NOT NULL,
  location_id  TEXT,
  area_id      TEXT,
  lifecycle    TEXT CHECK (lifecycle IN ('construction', 'operating')),
  osm_stalls   TEXT,
  access       TEXT CHECK (access IN ('yes', 'customers')),
  added_by     TEXT,                       -- users.id, manual rows
  added_at     TEXT,
  reviewed_by  TEXT,                       -- users.id, once kept, merged or rejected
  reviewed_at  TEXT
) STRICT;

INSERT INTO stations (rowid, id, code, opc, operator, name, address, municipality, region, lat, lon, source, status, osm_ref, codes, updated_at,
                      location_id, area_id, lifecycle, osm_stalls, access)
  SELECT old_rowid, id, code, opc, operator, name, address, municipality, region, lat, lon, source, status, osm_ref, codes, updated_at,
         location_id, area_id, lifecycle, osm_stalls, access
  FROM stations_copy;
DROP TABLE stations_copy;

CREATE INDEX stations_lat_lon ON stations (lat, lon);
-- A station from OSM (or added by hand) and the NAP station it became are
-- found by the OSM element and by the MOBI.E code, never by distance alone:
-- some NAP stations have wrong coordinates that only OSM has right.
CREATE INDEX stations_osm_ref ON stations (osm_ref);
CREATE INDEX stations_code ON stations (code);
CREATE INDEX stations_location ON stations (location_id) WHERE location_id IS NOT NULL;
CREATE INDEX stations_area ON stations (area_id) WHERE area_id IS NOT NULL;
-- Same as 0036, unchanged: the alert bell and the missing-stations queue.
CREATE INDEX stations_alert_candidates ON stations (id)
  WHERE status = 'missing_from_nap'
     OR (source = 'osm' AND status IN ('active', 'missing_from_osm'));
-- The manual-stations queue (src/manualqueue.ts), in the order it lists them.
-- Partial: only the manual stations waiting for a moderator have a row.
CREATE INDEX stations_manual_pending ON stations (added_at, id)
  WHERE source = 'manual' AND status = 'active' AND reviewed_at IS NULL;
-- The daily cap of added stations (src/addstation.ts), per person and day.
CREATE INDEX stations_manual_added ON stations (added_by, added_at)
  WHERE source = 'manual' AND added_by IS NOT NULL;
CREATE INDEX stations_municipality ON stations (municipality COLLATE NOCASE, id);
CREATE INDEX stations_opc ON stations (opc COLLATE NOCASE, id);

-- The search index keeps its rows (see the note at the top): the same rowids
-- with the same indexed text. Its triggers went with the old table.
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
