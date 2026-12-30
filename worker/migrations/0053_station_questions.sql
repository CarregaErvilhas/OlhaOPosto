-- What people can answer on site about a station (Docs/arquitetura.md, *Perguntas
-- sobre um posto*): the `questions` array of the NAP dashboard feed, on every
-- station it is about, whatever its source and with photos or not. JSON, read by
-- questionsOf (src/questions.ts); NULL when nothing is asked. The import writes it
-- (scripts/lib/questions.ts).
--
-- An ADD COLUMN writes no row. It replaces `notes`, which only places to confirm
-- had: nothing reads or writes that one any more, and it leaves in a later
-- migration, since the Worker still running while this one is applied reads it.
ALTER TABLE stations ADD COLUMN questions TEXT;
