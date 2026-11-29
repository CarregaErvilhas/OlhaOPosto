-- The locations that took over a dissolved one (Docs/arquitetura.md, *Locais*):
-- the new location of each station that was in it. Only the import knows
-- this, at the moment it dissolves the location: afterwards the stations
-- point at their new location and nothing says where they were. The page of
-- the dissolved location lists them; a location that comes back loses them.
-- Written only when a location dissolves (a few rows), never on a rerun.
CREATE TABLE location_successors (
  location_id  TEXT NOT NULL REFERENCES locations (id),
  successor_id TEXT NOT NULL REFERENCES locations (id),
  PRIMARY KEY (location_id, successor_id)
) STRICT, WITHOUT ROWID;
