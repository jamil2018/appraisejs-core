CREATE TABLE "ScenarioHelperProposalScope" (
  "targetProjectId" TEXT NOT NULL,
  "sourceRevision" TEXT NOT NULL,
  "previewHash" TEXT NOT NULL,
  "latestRevision" TEXT,
  "activeAttempt" TEXT,
  PRIMARY KEY ("targetProjectId", "sourceRevision"),
  CONSTRAINT "ScenarioHelperProposalScope_targetProjectId_fkey" FOREIGN KEY ("targetProjectId") REFERENCES "TargetProject" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "ScenarioHelperProposalJob" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "targetProjectId" TEXT NOT NULL,
  "sourceRevision" TEXT NOT NULL,
  "previewHash" TEXT NOT NULL,
  "view" TEXT NOT NULL,
  "previousRevision" TEXT,
  "proposedName" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "resultRevision" TEXT,
  "proposalJson" TEXT,
  "position" INTEGER,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "ScenarioHelperProposalJob_targetProjectId_fkey" FOREIGN KEY ("targetProjectId") REFERENCES "TargetProject" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "ScenarioHelperProposalJob_targetProjectId_sourceRevision_createdAt_id_idx" ON "ScenarioHelperProposalJob" ("targetProjectId", "sourceRevision", "createdAt", "id");
CREATE UNIQUE INDEX "ScenarioHelperProposalJob_targetProjectId_sourceRevision_position_key" ON "ScenarioHelperProposalJob" ("targetProjectId", "sourceRevision", "position");
