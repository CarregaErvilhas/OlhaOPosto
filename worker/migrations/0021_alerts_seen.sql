-- The alert bell for moderators and admins (src/alerts.ts): when each one last
-- cleared it. What came in after this mark (photos waiting, new accounts,
-- open removal requests, targets without a main photo, stations missing from
-- the NAP) counts as new. Null until their first look, which sets it to then,
-- so the bell does not start with every row ever made.
ALTER TABLE users ADD COLUMN alerts_seen_at TEXT;
