CREATE TABLE "ReportFailureExplanation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "reportStepId" TEXT NOT NULL,
    "evidenceKey" TEXT NOT NULL,
    "explanationJson" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReportFailureExplanation_reportStepId_fkey" FOREIGN KEY ("reportStepId") REFERENCES "ReportStep" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ReportFailureExplanation_reportStepId_evidenceKey_key" ON "ReportFailureExplanation"("reportStepId", "evidenceKey");
