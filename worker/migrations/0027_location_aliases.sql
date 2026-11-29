-- A location redrawn in OSM (Docs/arquitetura.md, *Locais*): a new element,
-- so a new id, for the same place. The import dissolves the old one and its
-- stations go to the new one; a moderator confirms it is the same place
-- (/admin/locais-mudados), and the old id then answers 301 to the new one,
-- as station_aliases does for stations. Its «Local» photos move with it. A
-- location that comes back to the model loses its alias (the import).
CREATE TABLE location_aliases (
  old_id     TEXT PRIMARY KEY REFERENCES locations (id),
  new_id     TEXT NOT NULL REFERENCES locations (id),
  created_by TEXT REFERENCES users (id),
  created_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;
