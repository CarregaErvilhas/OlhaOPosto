-- Answer points are awarded only when a moderator accepts a published comment
-- on a station as the answer to an open question (src/comments.ts,
-- acceptCommentAnswer), dated and counted from the acceptance date. The old
-- Worker awarded a pending comment's point at submit, with the date and month
-- of the comment; remove those pending rows so they cannot count later.
DELETE FROM points
 WHERE reason = 'answer'
   AND comment_id IN (SELECT id FROM comments WHERE status = 'pending');

-- The answer window is measured on the date of the point, for one person's
-- points: about one row per answer, one index.
CREATE INDEX points_user_created ON points (user_id, created_at);

-- Who accepted a published comment as an answer, and when. NULL until a
-- moderator accepts it; locations are never accepted (checked in the Worker).
ALTER TABLE comments ADD COLUMN answer_accepted_at TEXT;
ALTER TABLE comments ADD COLUMN answer_accepted_by TEXT REFERENCES users (id) ON DELETE SET NULL;
