-- A moderator moving a photo to another category or target (src/move.ts,
-- Docs/arquitetura.md, *Categorias das fotos*). One row per move: the
-- decisions history lists them, the author sees «Categoria corrigida» on
-- their uploads page, and the Panoramax tags of the move (OlhaOPosto|site,
-- OlhaOPosto|kind, osm|ref:EU:EVSE) are retried by the cron while
-- tags_synced_at is NULL. The category itself is not a column: it follows
-- from photos.kind and photos.evse_compact (src/categories.ts).
CREATE TABLE photo_moves (
  id INTEGER PRIMARY KEY,
  photo_id TEXT NOT NULL REFERENCES photos (id),
  from_category TEXT NOT NULL,
  from_station TEXT NOT NULL,
  from_socket TEXT,
  to_category TEXT NOT NULL,
  to_station TEXT NOT NULL,
  to_socket TEXT,
  moved_by TEXT NOT NULL REFERENCES users (id),
  moved_at TEXT NOT NULL,
  tags_synced_at TEXT
);
CREATE INDEX photo_moves_photo ON photo_moves (photo_id, moved_at);
-- The cron reads only the moves still to tag.
CREATE INDEX photo_moves_tags ON photo_moves (moved_at) WHERE tags_synced_at IS NULL;
CREATE INDEX photo_moves_moved_at ON photo_moves (moved_at);
