-- The SHA-256 of a photo's file of up to 4096 px, the one Panoramax gets
-- instead of the 2048 px one (POST /api/v1/photos/large). NULL on a photo that
-- has none: every photo sent before this column, and any no larger than
-- 2048 px. Two uses:
-- - Unique among the photos still alive, as full_sha256 is, so the file
--   Panoramax gets is never the same for two photos: it holds a file once per
--   gallery, and the two rows would end up naming one picture.
-- - It says which photos have a larger file to bring back from Panoramax when
--   they move to another gallery (src/relocate.ts).
-- Writes no rows: the column starts NULL and the index skips NULLs.
ALTER TABLE photos ADD COLUMN large_sha256 TEXT;
CREATE UNIQUE INDEX photos_large_sha256 ON photos (large_sha256)
  WHERE large_sha256 IS NOT NULL AND status IN ('uploading', 'pending', 'published', 'hidden');
