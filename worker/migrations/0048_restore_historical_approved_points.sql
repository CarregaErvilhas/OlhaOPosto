-- Migration 0046 rebuilt points and raised existing 'approved' rows from 1
-- to 2 points. That changed monthly rankings already closed; the new value
-- should apply only to approvals from then on. 0046 was applied in
-- production at 2026-12-19 14:15:08 UTC (d1_migrations). Restore the rows
-- created before that moment to 1 point; new approvals keep 2.
UPDATE points
   SET points = 1
 WHERE reason = 'approved'
   AND points = 2
   AND datetime(created_at) < datetime('2026-12-19 14:15:08');
