-- Points for answering an open question about a station (src/points.ts):
-- reason 'answer', for a comment instead of a photo. An approved photo goes
-- from 1 to 2 points, so that it is always worth more than an answer; the ones
-- already given go up too, or who came first would have less for the same work.
--
-- The CHECK on `reason` can only change by rebuilding the table. Nothing
-- references `points`. One row per award (a few per photo): about 5 rows
-- written for each, indexes included, once.
--
-- comment_id goes with its comment (a deleted comment's row leaves a day
-- later, purgeDeleted in src/comments.ts), and the award with it.
CREATE TABLE points_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id),
  photo_id TEXT REFERENCES photos (id),
  comment_id TEXT REFERENCES comments (id) ON DELETE CASCADE,
  points INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('approved', 'first_photo', 'refresh', 'answer')),
  month TEXT NOT NULL,   -- YYYY-MM (UTC) of the award
  created_at TEXT NOT NULL,
  CHECK ((reason = 'answer') = (comment_id IS NOT NULL))
);
INSERT INTO points_new (id, user_id, photo_id, points, reason, month, created_at)
SELECT id, user_id, photo_id, CASE reason WHEN 'approved' THEN 2 ELSE points END, reason, month, created_at FROM points;
DROP TABLE points;
ALTER TABLE points_new RENAME TO points;
CREATE INDEX points_user ON points (user_id, month);
CREATE INDEX points_photo ON points (photo_id);
-- One award per comment; only the answers are in it.
CREATE UNIQUE INDEX points_comment ON points (comment_id) WHERE comment_id IS NOT NULL;
