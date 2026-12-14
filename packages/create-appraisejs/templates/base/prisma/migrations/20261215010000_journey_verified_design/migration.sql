-- CreateTable
CREATE TABLE "JourneyDesign" (
    "journeyId" TEXT NOT NULL PRIMARY KEY,
    "targetProjectId" TEXT NOT NULL,
    "contractVersion" INTEGER NOT NULL DEFAULT 1,
    "discoveryRevisionId" TEXT,
    "scopeHash" TEXT,
    "environmentId" TEXT,
    "planJson" TEXT,
    "status" TEXT NOT NULL DEFAULT 'WAITING',
    "version" INTEGER NOT NULL DEFAULT 0,
    "runId" TEXT,
    "pendingOperation" TEXT,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "JourneyDesign_journeyId_targetProjectId_fkey" FOREIGN KEY ("journeyId", "targetProjectId") REFERENCES "QualityJourney" ("id", "targetProjectId") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "JourneyObservation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "journeyId" TEXT NOT NULL,
    "targetProjectId" TEXT NOT NULL,
    "discoveryRevisionId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "scopeHash" TEXT NOT NULL,
    "contextJson" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "generation" INTEGER NOT NULL,
    "signature" TEXT NOT NULL,
    "capturedAt" DATETIME NOT NULL,
    "captureVersion" INTEGER NOT NULL DEFAULT 1,
    "digest" TEXT NOT NULL,
    "snapshotJson" TEXT NOT NULL,
    CONSTRAINT "JourneyObservation_journeyId_targetProjectId_fkey" FOREIGN KEY ("journeyId", "targetProjectId") REFERENCES "JourneyDesign" ("journeyId", "targetProjectId") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "JourneyProductClaim" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "journeyId" TEXT NOT NULL,
    "targetProjectId" TEXT NOT NULL,
    "scopeHash" TEXT NOT NULL,
    "subjectKey" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "predecessorId" TEXT,
    "subject" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "signal" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "observationIdsJson" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "JourneyProductClaim_journeyId_targetProjectId_fkey" FOREIGN KEY ("journeyId", "targetProjectId") REFERENCES "JourneyDesign" ("journeyId", "targetProjectId") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "JourneyVerification" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "journeyId" TEXT NOT NULL,
    "targetProjectId" TEXT NOT NULL,
    "discoveryRevisionId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "probeId" TEXT NOT NULL,
    "probeHash" TEXT NOT NULL,
    "scopeHash" TEXT NOT NULL,
    "claimRevisionId" TEXT,
    "status" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "evidenceHash" TEXT NOT NULL,
    "observationIdsJson" TEXT NOT NULL,
    "resultJson" TEXT NOT NULL,
    "checkedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "method" TEXT NOT NULL DEFAULT 'OWNED_CHROMIUM_V1',
    CONSTRAINT "JourneyVerification_journeyId_targetProjectId_fkey" FOREIGN KEY ("journeyId", "targetProjectId") REFERENCES "JourneyDesign" ("journeyId", "targetProjectId") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "JourneyVerification_claimRevisionId_targetProjectId_scopeHash_fkey" FOREIGN KEY ("claimRevisionId", "targetProjectId", "scopeHash") REFERENCES "JourneyProductClaim" ("id", "targetProjectId", "scopeHash") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "JourneyDesignQuestion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "journeyId" TEXT NOT NULL,
    "targetProjectId" TEXT NOT NULL,
    "discoveryRevisionId" TEXT NOT NULL,
    "probeId" TEXT NOT NULL,
    "verificationId" TEXT NOT NULL,
    "prior" TEXT NOT NULL,
    "current" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "open" BOOLEAN NOT NULL DEFAULT true,
    "choice" TEXT,
    "note" TEXT NOT NULL DEFAULT '',
    CONSTRAINT "JourneyDesignQuestion_journeyId_targetProjectId_fkey" FOREIGN KEY ("journeyId", "targetProjectId") REFERENCES "JourneyDesign" ("journeyId", "targetProjectId") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "JourneyDesignCheckpoint" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "journeyId" TEXT NOT NULL,
    "targetProjectId" TEXT NOT NULL,
    "discoveryRevisionId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "detailJson" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "JourneyDesignCheckpoint_journeyId_targetProjectId_fkey" FOREIGN KEY ("journeyId", "targetProjectId") REFERENCES "JourneyDesign" ("journeyId", "targetProjectId") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "JourneyDesign_journeyId_targetProjectId_key" ON "JourneyDesign"("journeyId", "targetProjectId");

-- CreateIndex
CREATE INDEX "JourneyObservation_targetProjectId_scopeHash_route_signature_idx" ON "JourneyObservation"("targetProjectId", "scopeHash", "route", "signature");

-- CreateIndex
CREATE INDEX "JourneyObservation_journeyId_discoveryRevisionId_idx" ON "JourneyObservation"("journeyId", "discoveryRevisionId");

-- CreateIndex
CREATE UNIQUE INDEX "JourneyProductClaim_targetProjectId_scopeHash_subjectKey_revision_key" ON "JourneyProductClaim"("targetProjectId", "scopeHash", "subjectKey", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "JourneyProductClaim_id_targetProjectId_scopeHash_key" ON "JourneyProductClaim"("id", "targetProjectId", "scopeHash");

-- CreateIndex
CREATE INDEX "JourneyVerification_journeyId_discoveryRevisionId_probeId_checkedAt_idx" ON "JourneyVerification"("journeyId", "discoveryRevisionId", "probeId", "checkedAt");

-- CreateIndex
CREATE INDEX "JourneyVerification_claimRevisionId_status_idx" ON "JourneyVerification"("claimRevisionId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "JourneyVerification_runId_probeId_key" ON "JourneyVerification"("runId", "probeId");

-- CreateIndex
CREATE UNIQUE INDEX "JourneyDesignQuestion_journeyId_discoveryRevisionId_probeId_key" ON "JourneyDesignQuestion"("journeyId", "discoveryRevisionId", "probeId");

-- CreateIndex
CREATE INDEX "JourneyDesignCheckpoint_journeyId_discoveryRevisionId_createdAt_idx" ON "JourneyDesignCheckpoint"("journeyId", "discoveryRevisionId", "createdAt");
