CREATE TABLE "JourneyInvestigation" (
  "reportId" TEXT NOT NULL PRIMARY KEY,
  "reportHash" TEXT NOT NULL,
  "journeyId" TEXT NOT NULL,
  "targetProjectId" TEXT NOT NULL,
  "scenarioId" TEXT NOT NULL,
  "attemptId" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 1,
  "status" TEXT NOT NULL,
  "phase" TEXT NOT NULL,
  "resultJson" TEXT,
  "resultHash" TEXT,
  "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" DATETIME,
  CONSTRAINT "JourneyInvestigation_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "QualityJourneyTriageReport" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "JourneyInvestigation_attemptId_key" ON "JourneyInvestigation"("attemptId");
CREATE INDEX "JourneyInvestigation_targetProjectId_journeyId_idx" ON "JourneyInvestigation"("targetProjectId", "journeyId");
