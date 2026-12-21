-- Community station ratings and structured check-ins (src/feedback.ts):
-- signed-in OpenStreetMap accounts only. Shown on the station page and
-- through /api/v1/stations/{id}/feedback (consumed by postos.ocarroeletrico.com).
--
-- Two separate tables keep overall ratings distinct from temporal check-ins:
-- - station_ratings: one current 1-5 star score per (station, user), updated
--   in place so one account cannot skew the average by voting repeatedly.
-- - station_checkins: timestamped "ok" / "issue" session reports with optional
--   socket (point_id) and closed-enum issue tags (validated in TypeScript,
--   stored as a JSON array so each check-in is a single D1 write). The UI and
--   API aggregate check-ins over a rolling window (90 days) so a repaired
--   station is not buried by old faults.

CREATE TABLE station_ratings (
  station_id TEXT NOT NULL REFERENCES stations (id),
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  stars      INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (station_id, user_id)
) STRICT, WITHOUT ROWID;
-- "As minhas avaliações" on the account page.
CREATE INDEX station_ratings_user ON station_ratings (user_id, updated_at);

CREATE TABLE station_checkins (
  id         TEXT PRIMARY KEY,                 -- random UUID
  station_id TEXT NOT NULL REFERENCES stations (id),
  point_id   TEXT,                             -- evses.point_id within station_id, optional
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  outcome    TEXT NOT NULL CHECK (outcome IN ('ok', 'issue')),
  tags       TEXT NOT NULL DEFAULT '[]',       -- JSON array of validated tag slugs
  created_at TEXT NOT NULL,
  deleted_at TEXT                              -- soft-deleted; kept 24 h for quota/cooldown then purged by cron
) STRICT;
-- Station page, API, and station merges (prefix station_id): active recent check-ins, newest first.
CREATE INDEX station_checkins_station ON station_checkins (station_id, deleted_at, created_at);
-- Daily cap, per-station cooldown, and "As minhas avaliações".
CREATE INDEX station_checkins_user ON station_checkins (user_id, created_at);
-- 6-hour cron purge of soft-deleted check-ins.
CREATE INDEX station_checkins_deleted ON station_checkins (created_at) WHERE deleted_at IS NOT NULL;
