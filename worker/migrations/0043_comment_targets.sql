-- Comments on every target (src/comments.ts): a station of any source (NAP,
-- OpenStreetMap or added by hand), one of its sockets, or a location.
--
--   station_id   the station, or NULL for a comment on a location
--   location_id  the location (HUB-…, EST-…), or NULL for one on a station
--   point_id     the socket of that station (evses.point_id), optional; as in
--                station_checkins it has no foreign key
--
-- station_id was NOT NULL, so `comments` is rebuilt. It is a small table (at
-- most 10 comments a day per account): measured about 6 rows written per comment
-- and 3 per report, once. No large table is touched.
--
-- Dropping a table deletes its rows first, and that fires ON DELETE CASCADE
-- even with deferred foreign keys: dropping `comments` alone would empty
-- `comment_reports`. So the reports are copied and dropped before it.
PRAGMA defer_foreign_keys = true;

CREATE TABLE comment_reports_copy AS SELECT comment_id, user_id, reported_at FROM comment_reports;
DROP TABLE comment_reports;
CREATE TABLE comments_copy AS SELECT id, station_id, user_id, body, status, created_at, decided_by, decided_at FROM comments;
DROP TABLE comments;

CREATE TABLE comments (
  id          TEXT PRIMARY KEY,                 -- random UUID
  station_id  TEXT REFERENCES stations (id),
  location_id TEXT REFERENCES locations (id),
  point_id    TEXT,                             -- evses.point_id within station_id, optional
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body        TEXT NOT NULL CHECK (length(body) <= 1000 AND (status = 'deleted' OR length(body) >= 1)),
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'reported', 'hidden', 'deleted')),
  created_at  TEXT NOT NULL,
  decided_by  TEXT REFERENCES users (id) ON DELETE SET NULL,
  decided_at  TEXT,
  -- One target, and a socket only with its station.
  CHECK ((station_id IS NULL) <> (location_id IS NULL)),
  CHECK (point_id IS NULL OR station_id IS NOT NULL)
) STRICT;
INSERT INTO comments (id, station_id, user_id, body, status, created_at, decided_by, decided_at)
  SELECT id, station_id, user_id, body, status, created_at, decided_by, decided_at FROM comments_copy;
DROP TABLE comments_copy;

-- The same indexes as before (migrations 0029 and 0036).
CREATE INDEX comments_station ON comments (station_id, status, created_at) WHERE station_id IS NOT NULL;
CREATE INDEX comments_user ON comments (user_id, created_at);
CREATE INDEX comments_recent ON comments (created_at) WHERE status = 'published';
CREATE INDEX comments_open ON comments (created_at) WHERE status IN ('pending', 'reported');
CREATE INDEX comments_deleted ON comments (created_at) WHERE status = 'deleted';
-- The location page and its API: a location's published comments, newest first.
CREATE INDEX comments_location ON comments (location_id, status, created_at) WHERE location_id IS NOT NULL;

CREATE TABLE comment_reports (
  comment_id  TEXT NOT NULL REFERENCES comments (id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  reported_at TEXT NOT NULL,
  PRIMARY KEY (comment_id, user_id)
) STRICT, WITHOUT ROWID;
INSERT INTO comment_reports (comment_id, user_id, reported_at)
  SELECT comment_id, user_id, reported_at FROM comment_reports_copy;
DROP TABLE comment_reports_copy;
CREATE INDEX comment_reports_user ON comment_reports (user_id, reported_at);

-- Confirming a redrawn location repoints the aliases that led to the old one
-- (src/locationaliases.ts), so they stay one hop. A handful of rows.
CREATE INDEX location_aliases_new ON location_aliases (new_id);
