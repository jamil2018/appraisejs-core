CREATE TABLE "SavedScenarioProposal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "targetProjectId" TEXT NOT NULL,
    "scenarioId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "payloadJson" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SavedScenarioProposal_targetProjectId_fkey" FOREIGN KEY ("targetProjectId") REFERENCES "TargetProject" ("id") ON DELETE CASCADE ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "SavedScenarioProposal_targetProjectId_digest_key" ON "SavedScenarioProposal"("targetProjectId", "digest");
CREATE INDEX "SavedScenarioProposal_targetProjectId_createdAt_id_idx" ON "SavedScenarioProposal"("targetProjectId", "createdAt", "id");

CREATE TRIGGER "SavedScenarioProposal_no_update" BEFORE UPDATE ON "SavedScenarioProposal"
BEGIN SELECT RAISE(ABORT, 'Saved scenario proposals are immutable'); END;

CREATE TRIGGER "SavedScenarioProposal_no_replace" BEFORE INSERT ON "SavedScenarioProposal"
WHEN EXISTS (
    SELECT 1 FROM "SavedScenarioProposal"
    WHERE "id" = NEW."id"
       OR ("targetProjectId" = NEW."targetProjectId" AND "digest" = NEW."digest")
)
BEGIN SELECT RAISE(ABORT, 'Saved scenario proposals are immutable'); END;
