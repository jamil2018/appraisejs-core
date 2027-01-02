CREATE TABLE "JourneyInvestigationAttempt" (
  "reportId" TEXT NOT NULL,
  "reportHash" TEXT NOT NULL,
  "journeyId" TEXT NOT NULL,
  "targetProjectId" TEXT NOT NULL,
  "scenarioId" TEXT NOT NULL,
  "attemptId" TEXT NOT NULL PRIMARY KEY,
  "attempts" INTEGER NOT NULL DEFAULT 1,
  "status" TEXT NOT NULL,
  "phase" TEXT NOT NULL,
  "resultJson" TEXT,
  "resultHash" TEXT,
  "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" DATETIME,
  CONSTRAINT "JourneyInvestigationAttempt_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "QualityJourneyTriageReport" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "JourneyInvestigationAttempt_reportId_scenarioId_attempts_key" ON "JourneyInvestigationAttempt"("reportId", "scenarioId", "attempts");
CREATE INDEX "JourneyInvestigationAttempt_targetProjectId_journeyId_idx" ON "JourneyInvestigationAttempt"("targetProjectId", "journeyId");
