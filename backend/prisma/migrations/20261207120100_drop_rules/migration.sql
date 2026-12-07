-- The owner retired the reminder rules on 07/12 (KEHOACH 10.11); a rule or a firing still held stops the migration.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "Rule") OR EXISTS (SELECT 1 FROM "RuleFire") THEN
    RAISE EXCEPTION 'Rule or RuleFire still holds rows; nothing is dropped';
  END IF;
END $$;

DROP TABLE "RuleFire";
DROP TABLE "Rule";
DROP TYPE "RuleScope";
DROP TYPE "RuleTrigger";
DROP TYPE "RuleAction";
