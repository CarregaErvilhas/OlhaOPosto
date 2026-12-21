-- Moderation decisions that leave no trace anywhere else (src/modlog.ts), for
-- the decisions history (src/decisions.ts) and for «Por tratar» (src/inbox.ts),
-- where a decided item must not come back. Everything else already records who
-- and when on its own row: photos, photo_moves, comments, stations and the two
-- alias tables.
--
--   kind      takedown | flag | missing | redrawn
--   subject   the photo, station or location decided on
--   place     the station or location to link to in the history
--   decision  removed | kept | right | not_same
--   detail    the report's issue, or the station or location it is not
CREATE TABLE moderation_log (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL,
  subject    TEXT NOT NULL,
  place      TEXT,
  decision   TEXT NOT NULL,
  detail     TEXT,
  decided_by TEXT NOT NULL REFERENCES users (id),
  decided_at TEXT NOT NULL
) STRICT;
CREATE INDEX moderation_log_at ON moderation_log (decided_at);
CREATE INDEX moderation_log_subject ON moderation_log (kind, subject);

-- The history reads the newest decisions of each table, never a whole table.
-- Partial indexes over the few rows a moderator decided: building them reads
-- each table once and writes only those rows.
CREATE INDEX comments_decided ON comments (decided_at) WHERE decided_at IS NOT NULL;
CREATE INDEX stations_reviewed ON stations (reviewed_at) WHERE reviewed_at IS NOT NULL;
CREATE INDEX station_aliases_by ON station_aliases (created_at) WHERE created_by IS NOT NULL;
CREATE INDEX location_aliases_by ON location_aliases (created_at) WHERE created_by IS NOT NULL;

-- The bell counts what is waiting, for everyone (src/alerts.ts), and no longer
-- what is new for each moderator: nothing reads or writes this any more. One
-- row per moderator that had it.
UPDATE users SET alerts_seen_at = NULL WHERE alerts_seen_at IS NOT NULL;
