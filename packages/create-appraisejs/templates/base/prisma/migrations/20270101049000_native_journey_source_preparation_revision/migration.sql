ALTER TABLE "EngineNativeJourneyBinding" ADD COLUMN "preparationRevision" TEXT NOT NULL DEFAULT 'legacy';
DROP INDEX "EngineNativeJourneyBinding_targetProjectId_preparedCapsuleId_preparedCapsuleHash_environmentHash_engine_key";
CREATE UNIQUE INDEX "EngineNativeJourneyBinding_targetProjectId_preparedCapsuleId_preparedCapsuleHash_environmentHash_engine_preparationRevision_key" ON "EngineNativeJourneyBinding"("targetProjectId","preparedCapsuleId","preparedCapsuleHash","environmentHash","engine","preparationRevision");
