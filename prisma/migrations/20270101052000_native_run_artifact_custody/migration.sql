-- Null preserves historical native runs that did not qualify artifact custody.
ALTER TABLE "EngineNativeQualificationReceipt" ADD COLUMN "artifactManifestHash" TEXT;
CREATE TABLE "EngineNativeRunArtifact" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "qualificationReceiptId" TEXT NOT NULL,
  "targetProjectId" TEXT NOT NULL,
  "artifactId" TEXT NOT NULL,
  "caseId" TEXT NOT NULL,
  "stepId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "relativePath" TEXT NOT NULL,
  "fileName" TEXT NOT NULL,
  "size" INTEGER NOT NULL,
  "sha256" TEXT NOT NULL,
  "bytes" BLOB NOT NULL,
  "reportStepId" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EngineNativeRunArtifact_qualificationReceiptId_fkey" FOREIGN KEY ("qualificationReceiptId") REFERENCES "EngineNativeQualificationReceipt"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "EngineNativeRunArtifact_reportStepId_fkey" FOREIGN KEY ("reportStepId") REFERENCES "ReportStep"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "EngineNativeRunArtifact_qualificationReceiptId_artifactId_key" ON "EngineNativeRunArtifact"("qualificationReceiptId", "artifactId");
CREATE INDEX "EngineNativeRunArtifact_targetProjectId_qualificationReceiptId_idx" ON "EngineNativeRunArtifact"("targetProjectId", "qualificationReceiptId");
CREATE INDEX "EngineNativeRunArtifact_reportStepId_idx" ON "EngineNativeRunArtifact"("reportStepId");
