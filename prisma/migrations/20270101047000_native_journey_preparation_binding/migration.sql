CREATE TABLE "EngineNativeJourneyBinding" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "targetProjectId" TEXT NOT NULL,
  "journeyId" TEXT NOT NULL,
  "preparedCapsuleId" TEXT NOT NULL,
  "preparedCapsuleHash" TEXT NOT NULL,
  "engine" TEXT NOT NULL CHECK ("engine" IN ('playwright','selenium')),
  "environmentId" TEXT NOT NULL,
  "environmentHash" TEXT NOT NULL,
  "approvalHash" TEXT NOT NULL,
  "artifactHash" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("targetProjectId","artifactHash") REFERENCES "EngineNativeArtifact"("targetProjectId","artifactHash") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("preparedCapsuleId") REFERENCES "QualityJourneyPreparedRuntimeCapsule"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "EngineNativeJourneyBinding_targetProjectId_preparedCapsuleId_preparedCapsuleHash_environmentHash_engine_key" ON "EngineNativeJourneyBinding"("targetProjectId","preparedCapsuleId","preparedCapsuleHash","environmentHash","engine");
CREATE INDEX "EngineNativeJourneyBinding_targetProjectId_artifactHash_idx" ON "EngineNativeJourneyBinding"("targetProjectId","artifactHash");
