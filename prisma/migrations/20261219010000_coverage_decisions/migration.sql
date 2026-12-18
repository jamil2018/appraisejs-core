CREATE TABLE "CoverageDecision" (
    "hash" TEXT NOT NULL PRIMARY KEY,
    "targetProjectId" TEXT NOT NULL,
    "olderId" TEXT NOT NULL,
    "replacementId" TEXT NOT NULL,
    "snapshotHash" TEXT NOT NULL,
    "decision" TEXT NOT NULL CHECK ("decision" IN ('ARCHIVE','KEEP')),
    "evidenceJson" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ("olderId" <> "replacementId")
);
CREATE INDEX "CoverageDecision_targetProjectId_olderId_replacementId_snapshotHash_idx"
ON "CoverageDecision"("targetProjectId","olderId","replacementId","snapshotHash");
