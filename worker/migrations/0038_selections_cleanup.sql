-- A retired main photo whose copies are being deleted: credit_pending = 1
-- keeps the target reserved (src/credit.ts), and cleanup_at/cleanup_by name
-- the one cleaner allowed to delete its objects. Without an owner, two
-- concurrent syncCredits runs could both delete, and the second could remove a
-- successor's copies after the first released the target.
ALTER TABLE selections ADD COLUMN cleanup_at TEXT;
ALTER TABLE selections ADD COLUMN cleanup_by TEXT;
