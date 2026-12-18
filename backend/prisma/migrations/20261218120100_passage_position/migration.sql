-- A PASSAGE alone has a place in reading order (KEHOACH 10.18). Its own migration: a value added to an enum is used only
-- once the migration that added it has committed.
ALTER TABLE "Phrase" ADD CONSTRAINT "Phrase_passage_position" CHECK (("kind" = 'PASSAGE') = ("position" IS NOT NULL));
