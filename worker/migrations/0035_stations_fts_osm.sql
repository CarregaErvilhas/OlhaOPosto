-- Index osm_ref and osm_stalls in stations_fts so searching by OSM element
-- prefix or numeric id finds both OSM-only stations (and their charge_points)
-- and NAP stations linked to OSM.
DROP TRIGGER IF EXISTS stations_fts_insert;
DROP TRIGGER IF EXISTS stations_fts_delete;
DROP TRIGGER IF EXISTS stations_fts_update;
DROP TABLE IF EXISTS stations_fts;

CREATE VIRTUAL TABLE stations_fts USING fts5(
  id, code, name, address, municipality, operator, opc, codes, osm_ref, osm_stalls,
  content = 'stations', content_rowid = 'rowid',
  tokenize = 'unicode61 remove_diacritics 2'
);
INSERT INTO stations_fts (stations_fts) VALUES ('rebuild');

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
