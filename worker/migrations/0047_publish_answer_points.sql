-- Answer points belong to the day the comment is published (src/points.ts):
-- a first comment waiting for a moderator used to get its point at submit,
-- with the date and month of the comment. Remove those pending rows so that
-- approving them awards the point again under the new rules (approval date,
-- 30-day window on the date of the point). One-off pass over points; there
-- is a small bounded number of pending comments.
DELETE FROM points
 WHERE reason = 'answer'
   AND comment_id IN (SELECT id FROM comments WHERE status = 'pending');

-- The answer window is measured on the date of the point, for one person's
-- points: about one row per answer, one index.
CREATE INDEX points_user_created ON points (user_id, created_at);
