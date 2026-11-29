-- «Categoria errada?» (Docs/arquitetura.md, *Categorias das fotos*): a
-- visitor says a published photo is in the wrong category. Anonymous: only
-- the photo, the category suggested and when. One row per photo; the first
-- suggestion stays and the same photo flagged again writes nothing. A
-- moderator closes it (deletes the row), or moves the photo to the
-- suggested category, and then the moderation list no longer shows it.
CREATE TABLE photo_flags (
  photo_id   TEXT PRIMARY KEY REFERENCES photos (id),
  suggested  TEXT NOT NULL CHECK (suggested IN ('posto', 'tomada', 'chapa', 'local')),
  flagged_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;
