-- A coverage-only decision cannot authorize a TestCase mutation.
ALTER TABLE "CoverageDecision" ADD COLUMN "scope" TEXT NOT NULL DEFAULT 'TEST_CASE'
  CHECK ("scope" IN ('TEST_CASE','COVERAGE'));
CREATE INDEX "CoverageDecision_replacementId_idx" ON "CoverageDecision"("replacementId");
CREATE INDEX "CoverageDecision_olderId_idx" ON "CoverageDecision"("olderId");
CREATE TRIGGER "CoverageDecision_scope" BEFORE INSERT ON "CoverageDecision"
WHEN NOT EXISTS (SELECT 1 FROM "TargetProject" WHERE id=NEW.targetProjectId)
  OR NOT EXISTS (SELECT 1 FROM "TestCase" WHERE id=NEW.olderId AND targetProjectId=NEW.targetProjectId)
  OR NOT EXISTS (SELECT 1 FROM "TestCase" WHERE id=NEW.replacementId AND targetProjectId=NEW.targetProjectId)
BEGIN SELECT RAISE(ABORT, 'Coverage decision is outside its project'); END;
CREATE TRIGGER "CoverageDecision_project_history" BEFORE DELETE ON "TargetProject"
WHEN EXISTS (SELECT 1 FROM "CoverageDecision" WHERE targetProjectId=OLD.id)
BEGIN SELECT RAISE(ABORT, 'Project has retained coverage history'); END;
CREATE TRIGGER "CoverageDecision_case_history" BEFORE DELETE ON "TestCase"
WHEN EXISTS (SELECT 1 FROM "CoverageDecision" WHERE olderId=OLD.id OR replacementId=OLD.id)
BEGIN SELECT RAISE(ABORT, 'Test case has retained coverage history'); END;
