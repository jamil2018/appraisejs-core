-- A candidate identity only. Every edit independently reconciles the current database.
CREATE TABLE "ManualAuthoringOrigin" (
    "projectId" TEXT NOT NULL PRIMARY KEY,
    "canonicalIdentity" TEXT NOT NULL,
    CONSTRAINT "ManualAuthoringOrigin_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "TargetProject" ("id") ON DELETE CASCADE ON UPDATE RESTRICT
);

-- Never restore eligibility by deleting a Journey or disconnecting collaboration.
CREATE TRIGGER "manual_origin_journey" AFTER INSERT ON "QualityJourney"
BEGIN
  DELETE FROM "ManualAuthoringOrigin" WHERE "projectId" = NEW."targetProjectId";
END;
CREATE TRIGGER "manual_origin_collaboration" AFTER INSERT ON "CollaborationBinding"
BEGIN
  DELETE FROM "ManualAuthoringOrigin" WHERE "projectId" = NEW."targetProjectId";
END;
CREATE TRIGGER "manual_origin_import" AFTER INSERT ON "ProjectResourceOwnership"
BEGIN
  DELETE FROM "ManualAuthoringOrigin" WHERE "projectId" = NEW."targetProjectId";
END;

-- Multiple affected guards in one domain still advance that domain only once.
CREATE TABLE "ManualAuthoringBatchOffset" (
  "projectId" TEXT NOT NULL,
  "kind" TEXT NOT NULL CHECK ("kind" IN ('MODULE','LOCATOR_GROUP','LOCATOR','TEST_SUITE','TEST_CASE')),
  "extra" INTEGER NOT NULL CHECK (typeof("extra")='integer' AND "extra" BETWEEN 1 AND 2147483646),
  PRIMARY KEY ("projectId","kind"),
  FOREIGN KEY ("projectId") REFERENCES "ManualAuthoringOrigin" ("projectId") ON DELETE CASCADE ON UPDATE RESTRICT
);

-- Capture only local identities with a pristine insert history at upgrade.
-- Never recreate a missing marker on startup, re-registration or a later edit.
INSERT INTO "ManualAuthoringOrigin" ("projectId","canonicalIdentity")
SELECT p.id,p.canonicalIdentity FROM TargetProject p
WHERE p.kind='LOCAL_WORKSPACE' AND length(p.canonicalPath)>0
  AND (SELECT count(*) FROM QualityJourneySharedResourceCoverage c
       WHERE c.targetProjectId=p.id AND c.state='UNKNOWN' AND c.protocolVersion=1
         AND c.epoch=(SELECT count(*) FROM QualityJourneySharedResourceGuard g
                      WHERE g.targetProjectId=p.id AND g.kind=c.kind))=5
  AND NOT EXISTS (SELECT 1 FROM QualityJourneySharedResourceGuard g
                  WHERE g.targetProjectId=p.id AND (g.epoch<>0 OR g.resourceState<>'LIVE' OR g.coverageState<>'COMPLETE_V1'))
  AND NOT EXISTS (
    SELECT 1 FROM "CollaborationAttempt"
    UNION ALL
    SELECT 1 FROM "CollaborationAuthorityReceipt"
    UNION ALL
    SELECT 1 FROM "CollaborationBaseline"
    UNION ALL
    SELECT 1 FROM "CollaborationBinding" WHERE targetProjectId=p.id
    UNION ALL
    SELECT 1 FROM "CollaborationDecision"
    UNION ALL
    SELECT 1 FROM "CollaborationEntityMap"
    UNION ALL
    SELECT 1 FROM "CollaborationEnvironmentMapping"
    UNION ALL
    SELECT 1 FROM "CollaborationHandoffTicket"
    UNION ALL
    SELECT 1 FROM "CollaborationJournalEntry"
    UNION ALL
    SELECT 1 FROM "CollaborationMutationLock"
    UNION ALL
    SELECT 1 FROM "CollaborationNotification"
    UNION ALL
    SELECT 1 FROM "CollaborationOperation"
    UNION ALL
    SELECT 1 FROM "CollaborationOperationArtifact"
    UNION ALL
    SELECT 1 FROM "CollaborationOperationStep"
    UNION ALL
    SELECT 1 FROM "CollaborationPolicyGrant"
    UNION ALL
    SELECT 1 FROM "CollaborationReuseAsset"
    UNION ALL
    SELECT 1 FROM "CollaborationWorker"
    UNION ALL
    SELECT 1 FROM "ConflictResolution"
    UNION ALL
    SELECT 1 FROM "CoverageDecision"
    UNION ALL
    SELECT 1 FROM "FirstPublicationProofV2"
    UNION ALL
    SELECT 1 FROM "JourneyDesign"
    UNION ALL
    SELECT 1 FROM "JourneyDesignCheckpoint"
    UNION ALL
    SELECT 1 FROM "JourneyDesignQuestion"
    UNION ALL
    SELECT 1 FROM "JourneyObservation"
    UNION ALL
    SELECT 1 FROM "JourneyProductClaim"
    UNION ALL
    SELECT 1 FROM "JourneyStagePin"
    UNION ALL
    SELECT 1 FROM "JourneyStageVersion"
    UNION ALL
    SELECT 1 FROM "JourneyTemplateSelection"
    UNION ALL
    SELECT 1 FROM "JourneyTemplateVersion"
    UNION ALL
    SELECT 1 FROM "JourneyVerification"
    UNION ALL
    SELECT 1 FROM "ProjectResourceImport"
    UNION ALL
    SELECT 1 FROM "ProjectResourceOwnership"
    UNION ALL
    SELECT 1 FROM "QualityJourney" WHERE targetProjectId=p.id
    UNION ALL
    SELECT 1 FROM "QualityJourneyAnalysisAnswer"
    UNION ALL
    SELECT 1 FROM "QualityJourneyAnalysisDecision"
    UNION ALL
    SELECT 1 FROM "QualityJourneyAnalysisPublication"
    UNION ALL
    SELECT 1 FROM "QualityJourneyAnalysisQuestion"
    UNION ALL
    SELECT 1 FROM "QualityJourneyAnalysisRevision"
    UNION ALL
    SELECT 1 FROM "QualityJourneyArtifact"
    UNION ALL
    SELECT 1 FROM "QualityJourneyArtifactLink"
    UNION ALL
    SELECT 1 FROM "QualityJourneyAutomationMaterialization"
    UNION ALL
    SELECT 1 FROM "QualityJourneyAutomationMaterializationBinding"
    UNION ALL
    SELECT 1 FROM "QualityJourneyAutomationMaterializationSourceProof"
    UNION ALL
    SELECT 1 FROM "QualityJourneyAutomationRequestReceipt"
    UNION ALL
    SELECT 1 FROM "QualityJourneyAutomationTargetBinding"
    UNION ALL
    SELECT 1 FROM "QualityJourneyBlocker"
    UNION ALL
    SELECT 1 FROM "QualityJourneyClosure"
    UNION ALL
    SELECT 1 FROM "QualityJourneyCommand"
    UNION ALL
    SELECT 1 FROM "QualityJourneyCoordinatorHandoff"
    UNION ALL
    SELECT 1 FROM "QualityJourneyCoordinatorSession"
    UNION ALL
    SELECT 1 FROM "QualityJourneyCycle"
    UNION ALL
    SELECT 1 FROM "QualityJourneyDiscoveryRevision"
    UNION ALL
    SELECT 1 FROM "QualityJourneyDraft"
    UNION ALL
    SELECT 1 FROM "QualityJourneyDraftReuseAnnotation"
    UNION ALL
    SELECT 1 FROM "QualityJourneyE2ActorCustody"
    UNION ALL
    SELECT 1 FROM "QualityJourneyE2CampaignPolicy"
    UNION ALL
    SELECT 1 FROM "QualityJourneyE2Grant"
    UNION ALL
    SELECT 1 FROM "QualityJourneyE2OperationPreparation"
    UNION ALL
    SELECT 1 FROM "QualityJourneyE2Retirement"
    UNION ALL
    SELECT 1 FROM "QualityJourneyEvent"
    UNION ALL
    SELECT 1 FROM "QualityJourneyExecutionCancellationReceipt"
    UNION ALL
    SELECT 1 FROM "QualityJourneyExecutionConsent"
    UNION ALL
    SELECT 1 FROM "QualityJourneyExecutionCycle"
    UNION ALL
    SELECT 1 FROM "QualityJourneyExecutionEvidenceReceipt"
    UNION ALL
    SELECT 1 FROM "QualityJourneyExecutionRerunProposal"
    UNION ALL
    SELECT 1 FROM "QualityJourneyExecutionTestRun"
    UNION ALL
    SELECT 1 FROM "QualityJourneyExternalSubmissionAcceptance"
    UNION ALL
    SELECT 1 FROM "QualityJourneyExternalWorkClaimReceipt"
    UNION ALL
    SELECT 1 FROM "QualityJourneyLocatorEnsureReceipt"
    UNION ALL
    SELECT 1 FROM "QualityJourneyManagedWorkerWait"
    UNION ALL
    SELECT 1 FROM "QualityJourneyOwnedBrowser"
    UNION ALL
    SELECT 1 FROM "QualityJourneyPreparedRuntimeCapsule"
    UNION ALL
    SELECT 1 FROM "QualityJourneyProviderDispatchIntent"
    UNION ALL
    SELECT 1 FROM "QualityJourneyProviderObservation"
    UNION ALL
    SELECT 1 FROM "QualityJourneyProviderRun"
    UNION ALL
    SELECT 1 FROM "QualityJourneyProviderSlot"
    UNION ALL
    SELECT 1 FROM "QualityJourneyProviderSourceLedgerRecord"
    UNION ALL
    SELECT 1 FROM "QualityJourneyProviderSourceState"
    UNION ALL
    SELECT 1 FROM "QualityJourneyReportReview"
    UNION ALL
    SELECT 1 FROM "QualityJourneyReuseSeed"
    UNION ALL
    SELECT 1 FROM "QualityJourneyRevision"
    UNION ALL
    SELECT 1 FROM "QualityJourneyScenarioDecision"
    UNION ALL
    SELECT 1 FROM "QualityJourneyScenarioDecisionReceipt"
    UNION ALL
    SELECT 1 FROM "QualityJourneyScenarioPortfolioRevision"
    UNION ALL
    SELECT 1 FROM "QualityJourneyScenarioReviewComment"
    UNION ALL
    SELECT 1 FROM "QualityJourneyScenarioRevision"
    UNION ALL
    SELECT 1 FROM "QualityJourneySharedResourceClaim"
    UNION ALL
    SELECT 1 FROM "QualityJourneySharedResourceUse"
    UNION ALL
    SELECT 1 FROM "QualityJourneyTriageAssignment"
    UNION ALL
    SELECT 1 FROM "QualityJourneyTriageReport"
    UNION ALL
    SELECT 1 FROM "QualityJourneyWakeIntent"
    UNION ALL
    SELECT 1 FROM "QualityJourneyWorkAttempt"
    UNION ALL
    SELECT 1 FROM "QualityJourneyWorkAttemptSessionBinding"
    UNION ALL
    SELECT 1 FROM "QualityJourneyWorkAuthorization"
    UNION ALL
    SELECT 1 FROM "QualityJourneyWorkItem"
    UNION ALL
    SELECT 1 FROM "ScenarioDraftPublicationReceiptV2"
    UNION ALL SELECT 1 FROM StepDefinitionSearchReceipt WHERE journeyId IS NOT NULL
    UNION ALL SELECT 1 FROM StepDefinitionTelemetryEvent WHERE journeyId IS NOT NULL
    UNION ALL SELECT 1 FROM TestRun WHERE intent<>'INDEPENDENT'
    UNION ALL SELECT 1 FROM QualityJourneyManagedWorkerSlot WHERE reservationId IS NOT NULL OR journeyId IS NOT NULL OR targetProjectId IS NOT NULL OR attemptId IS NOT NULL OR setupExpiresAt IS NOT NULL
  );
