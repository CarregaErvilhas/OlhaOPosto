-- Comments on a station (src/comments.ts): free text from a signed-in
-- account, shown on the station page here and, the latest three, on the
-- postos site through /api/v1/stations/{id}/comments.
--
-- status: 'pending' until a moderator approves an account's first comment
-- (later ones publish at once); 'published'; 'reported' when three accounts
-- reported it, hidden until a moderator keeps it or hides it; 'hidden' by a
-- moderator, for good.
-- The author deletes their own: 'deleted', text emptied at once, the row
-- kept a day so deleting does not free a place in the daily cap, then the
-- cron removes it. Deleting the account deletes them all.
CREATE TABLE comments (
  id         TEXT PRIMARY KEY,                 -- random UUID
  station_id TEXT NOT NULL REFERENCES stations (id),
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body       TEXT NOT NULL CHECK (length(body) <= 1000 AND (status = 'deleted' OR length(body) >= 1)),
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'reported', 'hidden', 'deleted')),
  created_at TEXT NOT NULL,
  decided_by TEXT REFERENCES users (id) ON DELETE SET NULL,
  decided_at TEXT
) STRICT;
-- The station page and the API: a station's published comments, newest first.
CREATE INDEX comments_station ON comments (station_id, status, created_at);
-- The daily cap and "has one approved already": an account's comments.
CREATE INDEX comments_user ON comments (user_id, created_at);
-- «Últimos publicados» on the moderation page.
CREATE INDEX comments_recent ON comments (created_at) WHERE status = 'published';
-- The moderation list and the bell: only what waits for someone.
CREATE INDEX comments_open ON comments (created_at) WHERE status IN ('pending', 'reported');

-- «Denunciar»: one per account and comment. Three make it 'reported'; a
-- moderator who keeps it deletes its reports, so it takes three new ones.
CREATE TABLE comment_reports (
  comment_id  TEXT NOT NULL REFERENCES comments (id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  reported_at TEXT NOT NULL,
  PRIMARY KEY (comment_id, user_id)
) STRICT, WITHOUT ROWID;
