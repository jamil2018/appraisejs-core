CREATE TABLE "EngineNativeQualificationReceipt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "requestId" TEXT NOT NULL,
    "targetProjectId" TEXT NOT NULL,
    "artifactHash" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "environmentId" TEXT NOT NULL,
    "fixtureOrigin" TEXT NOT NULL,
    "engine" TEXT NOT NULL CHECK ("engine" IN ('playwright','selenium')),
    "status" TEXT NOT NULL CHECK ("status" IN ('RUNNING','COMPLETED','ERROR')),
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" DATETIME,
    "resultJson" TEXT,
    "reportText" TEXT,
    "reportHash" TEXT,
    "closureJson" TEXT,
    "receiptHash" TEXT,
    "exitCode" INTEGER,
    "errorMessage" TEXT,
    CONSTRAINT "EngineNativeQualificationReceipt_targetProjectId_artifactHash_fkey"
        FOREIGN KEY ("targetProjectId", "artifactHash") REFERENCES "EngineNativeArtifact" ("targetProjectId", "artifactHash")
        ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "EngineNativeQualificationReceipt_targetProjectId_caseId_startedAt_idx"
    ON "EngineNativeQualificationReceipt"("targetProjectId","caseId","startedAt");
CREATE UNIQUE INDEX "EngineNativeQualificationReceipt_targetProjectId_requestId_key" ON "EngineNativeQualificationReceipt"("targetProjectId","requestId");
