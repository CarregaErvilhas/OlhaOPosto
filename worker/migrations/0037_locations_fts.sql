-- Word search over locations (hubs and station areas), so /pesquisa lists
-- them next to the stations (Docs/arquitetura.md, *Locais*). Only the index:
-- the text stays in `locations`, and three triggers keep it in step, so the
-- import does not change. Same tokenizer as stations_fts (0035): no accents,
-- prefixes. osm_element holds `way/123`; the id holds HUB-w123 / EST-w123.
DROP TRIGGER IF EXISTS locations_fts_insert;
DROP TRIGGER IF EXISTS locations_fts_delete;
DROP TRIGGER IF EXISTS locations_fts_update;
DROP TABLE IF EXISTS locations_fts;

CREATE VIRTUAL TABLE locations_fts USING fts5(
  id, name, address, municipality, osm_element,
  content = 'locations', content_rowid = 'rowid',
  tokenize = 'unicode61 remove_diacritics 2'
);
INSERT INTO locations_fts (locations_fts) VALUES ('rebuild');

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
