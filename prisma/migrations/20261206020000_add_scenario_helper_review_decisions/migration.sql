CREATE TABLE "ScenarioHelperReviewDecision" (
    "targetProjectId" TEXT NOT NULL,
    "revision" TEXT NOT NULL,
    "previewHash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("targetProjectId", "revision"),
    CONSTRAINT "ScenarioHelperReviewDecision_project_fkey" FOREIGN KEY ("targetProjectId") REFERENCES "TargetProject" ("id") ON DELETE CASCADE ON UPDATE RESTRICT
);

CREATE TRIGGER "ScenarioHelperReviewDecision_no_update" BEFORE UPDATE ON "ScenarioHelperReviewDecision"
BEGIN SELECT RAISE(ABORT, 'Helper review decisions are immutable'); END;

CREATE TRIGGER "ScenarioHelperReviewDecision_no_replace" BEFORE INSERT ON "ScenarioHelperReviewDecision"
WHEN EXISTS (SELECT 1 FROM "ScenarioHelperReviewDecision" WHERE "targetProjectId" = NEW."targetProjectId" AND "revision" = NEW."revision")
BEGIN SELECT RAISE(ABORT, 'Helper review decisions are immutable'); END;
