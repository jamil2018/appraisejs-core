CREATE TABLE "JourneyProjectExport" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "journeyId" TEXT NOT NULL,
  "targetProjectId" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "phase" TEXT NOT NULL,
  "evidenceJson" TEXT NOT NULL,
  "evidenceHash" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "JourneyProjectExport_journeyId_targetProjectId_fkey" FOREIGN KEY ("journeyId","targetProjectId")
    REFERENCES "QualityJourney" ("id","targetProjectId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "JourneyProjectExport_requestId_phase_key" ON "JourneyProjectExport"("requestId","phase");
CREATE INDEX "JourneyProjectExport_journeyId_targetProjectId_createdAt_idx" ON "JourneyProjectExport"("journeyId","targetProjectId","createdAt");
