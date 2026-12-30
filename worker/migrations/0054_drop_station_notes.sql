-- `questions` (0053) replaced it: no code reads or writes it. No index, trigger
-- or view names it. Rewrites the table once: at most one row written per station
-- (Docs/cloudflare.md, section 4).
ALTER TABLE stations DROP COLUMN notes;
