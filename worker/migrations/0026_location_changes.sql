-- The locations each import changed (Docs/arquitetura.md, *Locais*), for the
-- moderators' list (/admin/locais-mudados): one line per location and run,
-- with the strongest change (new, revived, dissolved, changed, stations).
-- Written only for what a run changes, and kept for 30 days: the import
-- deletes older lines when it has something to write.
CREATE TABLE location_changes (
  changed_at  TEXT NOT NULL,
  location_id TEXT NOT NULL REFERENCES locations (id),
  change      TEXT NOT NULL CHECK (change IN ('new', 'revived', 'dissolved', 'changed', 'stations')),
  PRIMARY KEY (changed_at, location_id)
) STRICT, WITHOUT ROWID;
