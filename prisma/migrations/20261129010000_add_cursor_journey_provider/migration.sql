-- Widen the managed provider checks while preserving rows, foreign keys, indexes, and triggers.
PRAGMA foreign_keys=OFF;
-- Keep dependent foreign keys and triggers bound to the final table names while originals are renamed.
PRAGMA legacy_alter_table=ON;
BEGIN TRANSACTION;
-- Rebuild QualityJourney with the widened provider constraint.
ALTER TABLE "QualityJourney" RENAME TO "old_QualityJourney";
CREATE TABLE "QualityJourney" (
    "activeTriageReportId" TEXT,
    "id" TEXT NOT NULL PRIMARY KEY,
    "targetProjectId" TEXT NOT NULL,
    "rootIdempotencyKey" TEXT NOT NULL,
    "rootRequestHash" TEXT NOT NULL,
    "stage" TEXT NOT NULL DEFAULT 'INTAKE',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "activeCycleId" TEXT NOT NULL,
    "activeRevisionIdsJson" TEXT NOT NULL DEFAULT '{}',
    "analysisReviewHash" TEXT,
    "unresolvedQuestionIdsJson" TEXT NOT NULL DEFAULT '[]',
    "blockerIdsJson" TEXT NOT NULL DEFAULT '[]',
    "activeWorkItemIdsJson" TEXT NOT NULL DEFAULT '[]',
    "stateHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "activeDiscoveryRevisionId" TEXT,
    "activeScenarioPortfolioRevisionId" TEXT, "hostingMode" TEXT NOT NULL DEFAULT 'LEGACY_UNRESOLVED', "hostingProvenance" TEXT NOT NULL DEFAULT 'M03_SQL_V1:CLASSIFICATION_PENDING', "currentCoordinatorSessionId" TEXT REFERENCES "QualityJourneyCoordinatorSession"("id") ON DELETE RESTRICT ON UPDATE CASCADE, "ownershipVersion" INTEGER NOT NULL DEFAULT 0, "e2AdmissionVersion" INTEGER NOT NULL DEFAULT 0
  CHECK (typeof("e2AdmissionVersion") = 'integer' AND "e2AdmissionVersion" BETWEEN 0 AND 2147483646), "e2NativeStartsReserved" INTEGER NOT NULL DEFAULT 0
  CHECK (typeof("e2NativeStartsReserved") = 'integer' AND "e2NativeStartsReserved" BETWEEN 0 AND 6), "e2TurnStartsReserved" INTEGER NOT NULL DEFAULT 0
  CHECK (typeof("e2TurnStartsReserved") = 'integer' AND "e2TurnStartsReserved" BETWEEN 0 AND 5), "hostingContractVersion" INTEGER NOT NULL DEFAULT 1, "managedWorkerProvider" TEXT NOT NULL DEFAULT 'CODEX'
CHECK ("managedWorkerProvider" IN ('CODEX', 'CLAUDE_CODE', 'CURSOR')), "managedWorkerModel" TEXT, "managedWorkerEffort" TEXT,
    CONSTRAINT "QualityJourney_activeTriageReportId_fkey" FOREIGN KEY ("activeTriageReportId") REFERENCES "QualityJourneyTriageReport" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "QualityJourney_targetProjectId_fkey" FOREIGN KEY ("targetProjectId") REFERENCES "TargetProject" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "QualityJourney_activeDiscoveryRevisionId_fkey" FOREIGN KEY ("activeDiscoveryRevisionId") REFERENCES "QualityJourneyDiscoveryRevision" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "QualityJourney_activeScenarioPortfolioRevisionId_fkey" FOREIGN KEY ("activeScenarioPortfolioRevisionId") REFERENCES "QualityJourneyScenarioPortfolioRevision" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "QualityJourney" ("activeTriageReportId", "id", "targetProjectId", "rootIdempotencyKey", "rootRequestHash", "stage", "status", "activeCycleId", "activeRevisionIdsJson", "analysisReviewHash", "unresolvedQuestionIdsJson", "blockerIdsJson", "activeWorkItemIdsJson", "stateHash", "version", "createdAt", "updatedAt", "activeDiscoveryRevisionId", "activeScenarioPortfolioRevisionId", "hostingMode", "hostingProvenance", "currentCoordinatorSessionId", "ownershipVersion", "e2AdmissionVersion", "e2NativeStartsReserved", "e2TurnStartsReserved", "hostingContractVersion", "managedWorkerProvider", "managedWorkerModel", "managedWorkerEffort") SELECT "activeTriageReportId", "id", "targetProjectId", "rootIdempotencyKey", "rootRequestHash", "stage", "status", "activeCycleId", "activeRevisionIdsJson", "analysisReviewHash", "unresolvedQuestionIdsJson", "blockerIdsJson", "activeWorkItemIdsJson", "stateHash", "version", "createdAt", "updatedAt", "activeDiscoveryRevisionId", "activeScenarioPortfolioRevisionId", "hostingMode", "hostingProvenance", "currentCoordinatorSessionId", "ownershipVersion", "e2AdmissionVersion", "e2NativeStartsReserved", "e2TurnStartsReserved", "hostingContractVersion", "managedWorkerProvider", "managedWorkerModel", "managedWorkerEffort" FROM "old_QualityJourney";
DROP TABLE "old_QualityJourney";
-- Restore index QualityJourney_activeDiscoveryRevisionId_key.
CREATE UNIQUE INDEX "QualityJourney_activeDiscoveryRevisionId_key" ON "QualityJourney"("activeDiscoveryRevisionId");
-- Restore index QualityJourney_activeScenarioPortfolioRevisionId_key.
CREATE UNIQUE INDEX "QualityJourney_activeScenarioPortfolioRevisionId_key" ON "QualityJourney"("activeScenarioPortfolioRevisionId");
-- Restore index QualityJourney_activeTriageReportId_key.
CREATE UNIQUE INDEX "QualityJourney_activeTriageReportId_key" ON "QualityJourney"("activeTriageReportId");
-- Restore index QualityJourney_currentCoordinatorSessionId_key.
CREATE UNIQUE INDEX "QualityJourney_currentCoordinatorSessionId_key" ON "QualityJourney"("currentCoordinatorSessionId");
-- Restore index QualityJourney_e2_lineage_key.
CREATE UNIQUE INDEX "QualityJourney_e2_lineage_key" ON "QualityJourney"("id", "targetProjectId");
-- Restore index QualityJourney_targetProjectId_rootIdempotencyKey_key.
CREATE UNIQUE INDEX "QualityJourney_targetProjectId_rootIdempotencyKey_key" ON "QualityJourney"("targetProjectId", "rootIdempotencyKey");
-- Restore index QualityJourney_targetProjectId_stage_idx.
CREATE INDEX "QualityJourney_targetProjectId_stage_idx" ON "QualityJourney"("targetProjectId", "stage");
-- Restore index QualityJourney_targetProjectId_status_idx.
CREATE INDEX "QualityJourney_targetProjectId_status_idx" ON "QualityJourney"("targetProjectId", "status");
-- Restore trigger QualityJourney_active_report_scope.
CREATE TRIGGER "QualityJourney_active_report_scope" BEFORE UPDATE OF "activeTriageReportId" ON "QualityJourney"
WHEN NEW.activeTriageReportId IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "QualityJourneyTriageReport" r WHERE r.id = NEW.activeTriageReportId AND r.journeyId = NEW.id)
BEGIN SELECT RAISE(ABORT, 'Quality Journey active report scope mismatch'); END;
-- Restore trigger QualityJourney_current_session_scope.
CREATE TRIGGER "QualityJourney_current_session_scope" BEFORE UPDATE OF "currentCoordinatorSessionId", "targetProjectId" ON "QualityJourney"
WHEN NEW."currentCoordinatorSessionId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "QualityJourneyCoordinatorSession" s
  WHERE s."id"=NEW."currentCoordinatorSessionId" AND s."journeyId"=NEW."id" AND s."targetProjectId"=NEW."targetProjectId")
BEGIN SELECT RAISE(ABORT, 'current coordinator session target scope mismatch'); END;
-- Restore trigger QualityJourney_current_session_scope_insert.
CREATE TRIGGER "QualityJourney_current_session_scope_insert" BEFORE INSERT ON "QualityJourney"
WHEN NEW."currentCoordinatorSessionId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "QualityJourneyCoordinatorSession" s
  WHERE s."id"=NEW."currentCoordinatorSessionId" AND s."journeyId"=NEW."id" AND s."targetProjectId"=NEW."targetProjectId")
BEGIN SELECT RAISE(ABORT, 'current coordinator session target scope mismatch'); END;
-- Restore trigger QualityJourney_e2_reservations_monotonic.
CREATE TRIGGER "QualityJourney_e2_reservations_monotonic"
BEFORE UPDATE ON "QualityJourney"
WHEN NEW."e2AdmissionVersion" < OLD."e2AdmissionVersion"
  OR NEW."e2NativeStartsReserved" < OLD."e2NativeStartsReserved"
  OR NEW."e2TurnStartsReserved" < OLD."e2TurnStartsReserved"
BEGIN
  SELECT RAISE(ABORT, 'E2 Journey reservations cannot decrease');
END;
-- Restore trigger m04_invalidate_journey_revision.
CREATE TRIGGER "m04_invalidate_journey_revision" AFTER UPDATE OF activeRevisionIdsJson, activeCycleId, status ON "QualityJourney"
WHEN NEW."activeRevisionIdsJson" IS NOT OLD."activeRevisionIdsJson" OR NEW."activeCycleId" IS NOT OLD."activeCycleId" OR NEW."status" IN ('PAUSED', 'CLOSED')
BEGIN
  UPDATE "QualityJourneyProviderDispatchIntent"
    SET "status" = 'INVALIDATED', "invalidatedAt" = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
    WHERE "providerRunId" IN (SELECT "id" FROM "QualityJourneyProviderRun" WHERE "journeyId" = NEW."id")
      AND "armedAt" IS NULL AND "invalidatedAt" IS NULL AND "reconciledAt" IS NULL;
  UPDATE "QualityJourneyProviderRun" SET "status" = 'INVALIDATED'
    WHERE "journeyId" = NEW."id"
      AND NOT EXISTS (SELECT 1 FROM "QualityJourneyProviderDispatchIntent" i WHERE i."providerRunId" = "QualityJourneyProviderRun"."id" AND i."armedAt" IS NOT NULL)
      AND EXISTS (SELECT 1 FROM "QualityJourneyProviderDispatchIntent" i WHERE i."providerRunId" = "QualityJourneyProviderRun"."id" AND i."invalidatedAt" IS NOT NULL);
END;
-- Restore trigger m04_journey_state_wake.
CREATE TRIGGER "m04_journey_state_wake" AFTER UPDATE OF "version" ON "QualityJourney"
WHEN NEW."hostingMode" = 'APP_SERVER_LOCAL_V1' AND NEW."version" <> OLD."version"
BEGIN
  INSERT INTO "QualityJourneyWakeIntent" ("id", "journeyId", "targetProjectId", "causeKey", "reason", "status", "claimEpoch")
  VALUES ('qjw_state_' || NEW."id" || ':' || NEW."version", NEW."id", NEW."targetProjectId", 'state:' || NEW."version", 'STATE_CHANGED', 'PENDING', 0);
END;
-- Rebuild QualityJourneyDraft with the widened provider constraint.
ALTER TABLE "QualityJourneyDraft" RENAME TO "old_QualityJourneyDraft";
CREATE TABLE "QualityJourneyDraft" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "targetProjectId" TEXT NOT NULL,
    "createIdempotencyKey" TEXT NOT NULL,
    "createRequestHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "requirementJson" TEXT NOT NULL DEFAULT '{}',
    "currentStep" INTEGER NOT NULL DEFAULT 0,
    "predecessorJourneyId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "draftHash" TEXT NOT NULL,
    "confirmationKey" TEXT,
    "confirmationRequestHash" TEXT,
    "confirmedRequirementHash" TEXT,
    "confirmedSourceVersion" INTEGER,
    "confirmedDraftHash" TEXT,
    "confirmedJourneyId" TEXT,
    "confirmedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL, "managedWorkerProvider" TEXT NOT NULL DEFAULT 'CODEX'
CHECK ("managedWorkerProvider" IN ('CODEX', 'CLAUDE_CODE', 'CURSOR')), "managedWorkerModel" TEXT, "managedWorkerEffort" TEXT,
    CONSTRAINT "QualityJourneyDraft_targetProjectId_fkey" FOREIGN KEY ("targetProjectId") REFERENCES "TargetProject" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "QualityJourneyDraft_confirmedJourneyId_fkey" FOREIGN KEY ("confirmedJourneyId") REFERENCES "QualityJourney" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "QualityJourneyDraft" ("id", "targetProjectId", "createIdempotencyKey", "createRequestHash", "status", "requirementJson", "currentStep", "predecessorJourneyId", "version", "draftHash", "confirmationKey", "confirmationRequestHash", "confirmedRequirementHash", "confirmedSourceVersion", "confirmedDraftHash", "confirmedJourneyId", "confirmedAt", "createdAt", "updatedAt", "managedWorkerProvider", "managedWorkerModel", "managedWorkerEffort") SELECT "id", "targetProjectId", "createIdempotencyKey", "createRequestHash", "status", "requirementJson", "currentStep", "predecessorJourneyId", "version", "draftHash", "confirmationKey", "confirmationRequestHash", "confirmedRequirementHash", "confirmedSourceVersion", "confirmedDraftHash", "confirmedJourneyId", "confirmedAt", "createdAt", "updatedAt", "managedWorkerProvider", "managedWorkerModel", "managedWorkerEffort" FROM "old_QualityJourneyDraft";
DROP TABLE "old_QualityJourneyDraft";
-- Restore index QualityJourneyDraft_confirmedJourneyId_key.
CREATE UNIQUE INDEX "QualityJourneyDraft_confirmedJourneyId_key" ON "QualityJourneyDraft"("confirmedJourneyId");
-- Restore index QualityJourneyDraft_targetProjectId_createIdempotencyKey_key.
CREATE UNIQUE INDEX "QualityJourneyDraft_targetProjectId_createIdempotencyKey_key" ON "QualityJourneyDraft"("targetProjectId", "createIdempotencyKey");
-- Restore index QualityJourneyDraft_targetProjectId_status_updatedAt_idx.
CREATE INDEX "QualityJourneyDraft_targetProjectId_status_updatedAt_idx" ON "QualityJourneyDraft"("targetProjectId", "status", "updatedAt");
COMMIT;
PRAGMA legacy_alter_table=OFF;
PRAGMA foreign_keys=ON;
