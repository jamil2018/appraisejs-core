ALTER TABLE "EngineNativeQualificationReceipt" ADD COLUMN "credentialMode" TEXT;
ALTER TABLE "EngineNativeQualificationReceipt" ADD COLUMN "credentialScopeVersion" INTEGER;
ALTER TABLE "EngineNativeQualificationReceipt" ADD COLUMN "credentialIssueHash" TEXT;
CREATE TABLE "EngineNativeCredentialIssue" (
  "qualificationReceiptId" TEXT NOT NULL PRIMARY KEY,
  "requestId" TEXT NOT NULL UNIQUE,
  "targetProjectId" TEXT NOT NULL,
  "testRunId" TEXT NOT NULL,
  "caseId" TEXT NOT NULL,
  "environmentId" TEXT NOT NULL,
  "environmentScopeVersion" INTEGER NOT NULL,
  "origin" TEXT NOT NULL,
  "engine" TEXT NOT NULL,
  "artifactHash" TEXT NOT NULL,
  "issuedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "issueHash" TEXT NOT NULL,
  CONSTRAINT "EngineNativeCredentialIssue_qualificationReceiptId_fkey" FOREIGN KEY ("qualificationReceiptId") REFERENCES "EngineNativeQualificationReceipt" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "EngineNativeCredentialIssue_targetProjectId_testRunId_idx" ON "EngineNativeCredentialIssue"("targetProjectId", "testRunId");
