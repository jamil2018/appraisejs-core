-- CreateTable
CREATE TABLE "ProjectMemoryRevision" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "targetProjectId" TEXT NOT NULL,
    "entitlement" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "revision" TEXT NOT NULL,
    "sourceGroup" TEXT NOT NULL,
    "messageId" TEXT,
    "caseId" TEXT,
    "environmentId" TEXT NOT NULL,
    "scopeVersion" INTEGER NOT NULL,
    "route" TEXT NOT NULL,
    "identity" TEXT NOT NULL,
    "subject" TEXT,
    "property" TEXT,
    "value" TEXT,
    "authority" TEXT NOT NULL,
    "predecessor" TEXT,
    "recordedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProjectMemoryRevision_targetProjectId_fkey" FOREIGN KEY ("targetProjectId") REFERENCES "TargetProject" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ProjectMemoryRevision_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "ProjectConversationMessage" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ProjectMemoryRevision_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "TestCase" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Keep legacy provenance unknown. Never infer review intent from the actor column.
ALTER TABLE "QualityJourneyAnalysisDecision" ADD COLUMN "approvalMode" TEXT NOT NULL DEFAULT 'UNKNOWN';

-- CreateIndex
CREATE INDEX "ProjectMemoryRevision_targetProjectId_entitlement_recordedAt_idx" ON "ProjectMemoryRevision"("targetProjectId", "entitlement", "recordedAt");

-- CreateIndex
CREATE INDEX "ProjectMemoryRevision_targetProjectId_identity_idx" ON "ProjectMemoryRevision"("targetProjectId", "identity");

-- CreateIndex
CREATE INDEX "ProjectMemoryRevision_caseId_idx" ON "ProjectMemoryRevision"("caseId");

-- CreateIndex
CREATE INDEX "ProjectMemoryRevision_messageId_idx" ON "ProjectMemoryRevision"("messageId");
