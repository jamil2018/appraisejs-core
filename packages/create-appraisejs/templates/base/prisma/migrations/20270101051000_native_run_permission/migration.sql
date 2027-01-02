-- Native permission decisions are distinct from the native wire-consumption
-- proof. No row is evidence that an allowed request actually went to the site.
CREATE TABLE "EngineNativeRunPermission" (
  "requestId" TEXT NOT NULL PRIMARY KEY,
  "qualificationReceiptId" TEXT NOT NULL,
  "targetProjectId" TEXT NOT NULL,
  "testRunId" TEXT NOT NULL,
  "caseId" TEXT NOT NULL,
  "stepId" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "method" TEXT NOT NULL,
  "path" TEXT NOT NULL,
  "scopeHash" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "requestedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" DATETIME NOT NULL,
  "decidedAt" DATETIME,
  "decisionSource" TEXT,
  "decisionHash" TEXT,
  CONSTRAINT "EngineNativeRunPermission_qualificationReceiptId_fkey"
    FOREIGN KEY ("qualificationReceiptId") REFERENCES "EngineNativeQualificationReceipt"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "EngineNativeRunPermission_qualificationReceiptId_status_idx" ON "EngineNativeRunPermission"("qualificationReceiptId", "status");
CREATE INDEX "EngineNativeRunPermission_targetProjectId_testRunId_status_idx" ON "EngineNativeRunPermission"("targetProjectId", "testRunId", "status");
