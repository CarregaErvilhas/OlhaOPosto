-- Galleries on Panoramax (Docs/arquitetura.md, *Galerias no Panoramax*): one
-- upload set, and so one sequence, per station and per location (hub or
-- station area). The viewer then steps from photo to photo of the same place
-- with its own arrows. Photos go to Panoramax only once approved, into the
-- gallery of where they are: a «Local» photo into its location's, any other
-- into its station's.
--
--   kind, ref   'station' and the station id, or 'location' and the location
--               id. A merge (src/merge.ts) or a redrawn location
--               (src/locationaliases.ts) renames the ref when the new id has
--               no gallery yet, so the photos stay where they are.
--   upload_set  the Panoramax upload set. Created on the first approval;
--               two approvals racing both create one, and the second to
--               write here deletes its own and uses this one.
--   lat, lon    where every photo of the gallery goes: the station's or the
--               location's position when the gallery was made, moved a few
--               metres when another gallery was already there, so no two
--               galleries share a point on the map. Fixed from then on.
CREATE TABLE galleries (
  kind       TEXT NOT NULL CHECK (kind IN ('station', 'location')),
  ref        TEXT NOT NULL,
  upload_set TEXT NOT NULL,
  lat        REAL NOT NULL,
  lon        REAL NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (kind, ref)
) STRICT, WITHOUT ROWID;
-- Which gallery a photo's upload set is, and the galleries near a new one.
CREATE UNIQUE INDEX galleries_upload_set ON galleries (upload_set);
CREATE INDEX galleries_position ON galleries (lat, lon);

-- The SHA-256 of the 2048 px file, so the same file sent twice is refused at
-- once (Panoramax refused it when photos reached it on upload; now they reach
-- it only on approval). NULL on photos sent before this column, and on
-- external ones; the index skips those. Unique among the photos still alive,
-- the same list src/photos.ts checks, so two uploads of one file at the same
-- moment cannot both get in; a failed or removed one frees the file.
ALTER TABLE photos ADD COLUMN full_sha256 TEXT;
CREATE UNIQUE INDEX photos_full_sha256 ON photos (full_sha256)
  WHERE full_sha256 IS NOT NULL AND status IN ('uploading', 'pending', 'published', 'hidden');
