-- Explicit V2 evidence and publication storage. The V1 ledgers are untouched.
CREATE TABLE "FirstPublicationProofV2" (
    "digest" TEXT NOT NULL PRIMARY KEY CHECK(length("digest") = 64 AND "digest" NOT GLOB '*[^0-9a-f]*'),
    "kind" TEXT NOT NULL CHECK("kind" = 'JOURNEY_FREE_V2'),
    "targetProjectId" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "draftVersion" INTEGER NOT NULL CHECK(typeof("draftVersion") = 'integer' AND "draftVersion" >= 1),
    "suiteId" TEXT NOT NULL,
    "moduleId" TEXT NOT NULL,
    "releaseManifestDigest" TEXT NOT NULL CHECK(length("releaseManifestDigest") = 64 AND "releaseManifestDigest" NOT GLOB '*[^0-9a-f]*'),
    "suiteGuardDigest" TEXT NOT NULL CHECK(length("suiteGuardDigest") = 64 AND "suiteGuardDigest" NOT GLOB '*[^0-9a-f]*'),
    "moduleGuardDigest" TEXT NOT NULL CHECK(length("moduleGuardDigest") = 64 AND "moduleGuardDigest" NOT GLOB '*[^0-9a-f]*'),
    "bindingJson" TEXT NOT NULL CHECK(length(CAST("bindingJson" AS BLOB)) <= 65536 AND json_valid("bindingJson")),
    "guardSetJson" TEXT NOT NULL CHECK(length(CAST("guardSetJson" AS BLOB)) <= 8192 AND json_valid("guardSetJson")),
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "FirstPublicationProofV2_targetProjectId_key"
ON "FirstPublicationProofV2" ("targetProjectId");

CREATE TABLE "ScenarioDraftPublicationReceiptV2" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "proofDigest" TEXT NOT NULL,
    "targetProjectId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL CHECK(length("requestHash") = 64 AND "requestHash" NOT GLOB '*[^0-9a-f]*'),
    "draftId" TEXT NOT NULL,
    "draftVersion" INTEGER NOT NULL CHECK(typeof("draftVersion") = 'integer' AND "draftVersion" >= 1),
    "suiteId" TEXT NOT NULL,
    "testCaseId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ScenarioDraftPublicationReceiptV2_proofDigest_fkey" FOREIGN KEY ("proofDigest") REFERENCES "FirstPublicationProofV2" ("digest") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "ScenarioDraftPublicationReceiptV2_proofDigest_key"
ON "ScenarioDraftPublicationReceiptV2" ("proofDigest");
CREATE UNIQUE INDEX "ScenarioDraftPublicationReceiptV2_testCaseId_key"
ON "ScenarioDraftPublicationReceiptV2" ("testCaseId");
CREATE UNIQUE INDEX "ScenarioDraftPublicationReceiptV2_targetProjectId_requestId_key"
ON "ScenarioDraftPublicationReceiptV2" ("targetProjectId", "requestId");
CREATE UNIQUE INDEX "ScenarioDraftPublicationReceiptV2_targetProjectId_draftId_draftVersion_key"
ON "ScenarioDraftPublicationReceiptV2" ("targetProjectId", "draftId", "draftVersion");

-- These are storage membership and CAS observations, not release authority.
CREATE TRIGGER "FirstPublicationProofV2_insert_scope"
BEFORE INSERT ON "FirstPublicationProofV2"
WHEN json_extract(NEW."bindingJson",'$.version') IS NOT 2
 OR json_extract(NEW."bindingJson",'$.projectId') IS NOT NEW."targetProjectId"
 OR json_extract(NEW."bindingJson",'$.draftId') IS NOT NEW."draftId"
 OR json_extract(NEW."bindingJson",'$.draftVersion') IS NOT NEW."draftVersion"
 OR json_extract(NEW."bindingJson",'$.suiteId') IS NOT NEW."suiteId"
 OR json_extract(NEW."bindingJson",'$.releaseManifestDigest') IS NOT NEW."releaseManifestDigest"
 OR json_array_length(NEW."guardSetJson") IS NOT 2
 OR NOT EXISTS (
    SELECT 1 FROM "AuthoringScenarioDraft" d
    JOIN "TestSuite" s ON s."id" = d."suiteId" AND s."targetProjectId" = d."targetProjectId"
    JOIN "Module" m ON m."id" = s."moduleId" AND m."targetProjectId" = s."targetProjectId"
    WHERE d."id" = NEW."draftId" AND d."targetProjectId" = NEW."targetProjectId"
      AND d."version" = NEW."draftVersion" AND s."id" = NEW."suiteId" AND m."id" = NEW."moduleId"
      AND s."archivedAt" IS NULL AND m."archivedAt" IS NULL
 )
 OR 2 <> (
    SELECT count(*) FROM "QualityJourneySharedResourceGuard" g
    WHERE g."targetProjectId" = NEW."targetProjectId"
      AND g."coverageState" = 'COMPLETE_V1' AND g."resourceState" = 'LIVE' AND g."deletedAt" IS NULL
      AND ((g."kind" = 'TEST_SUITE' AND g."resourceId" = NEW."suiteId" AND g."coverageDigest" = NEW."suiteGuardDigest")
        OR (g."kind" = 'MODULE' AND g."resourceId" = NEW."moduleId" AND g."coverageDigest" = NEW."moduleGuardDigest"))
      AND EXISTS (SELECT 1 FROM json_each(NEW."guardSetJson") b
        WHERE json_extract(b.value,'$.kind') = g."kind" AND json_extract(b.value,'$.resourceId') = g."resourceId"
          AND json_extract(b.value,'$.coverageDigest') = g."coverageDigest" AND json_extract(b.value,'$.epoch') = g."epoch")
 )
 OR json_array_length(NEW."bindingJson",'$.after') IS NOT 5
 OR 5 <> (
    SELECT count(*) FROM "QualityJourneySharedResourceCoverage" c
    WHERE c."targetProjectId" = NEW."targetProjectId" AND c."protocolVersion" = 1 AND c."state" = 'UNKNOWN'
      AND EXISTS (SELECT 1 FROM json_each(NEW."bindingJson",'$.after') a
        WHERE json_extract(a.value,'$.kind') = c."kind" AND json_extract(a.value,'$.epoch') = c."epoch")
 )
BEGIN SELECT RAISE(ABORT, 'First publication V2 proof scope or epochs refused'); END;

-- SQLite conflict replacement need not fire delete triggers. Refuse duplicates before insertion.
CREATE TRIGGER "FirstPublicationProofV2_no_replace"
BEFORE INSERT ON "FirstPublicationProofV2"
WHEN EXISTS (SELECT 1 FROM "FirstPublicationProofV2" p
    WHERE p."digest" = NEW."digest" OR p."targetProjectId" = NEW."targetProjectId")
BEGIN SELECT RAISE(ABORT, 'First publication V2 proof is append-only'); END;

CREATE TRIGGER "ScenarioDraftPublicationReceiptV2_insert_scope"
BEFORE INSERT ON "ScenarioDraftPublicationReceiptV2"
WHEN NOT EXISTS (
    SELECT 1 FROM "FirstPublicationProofV2" p
    JOIN "AuthoringScenarioDraft" d ON d."id" = p."draftId"
      AND d."targetProjectId" = p."targetProjectId" AND d."version" = p."draftVersion" AND d."suiteId" = p."suiteId"
    JOIN "TestCase" c ON c."id" = NEW."testCaseId" AND c."targetProjectId" = p."targetProjectId" AND c."archivedAt" IS NULL
    JOIN "_TestSuiteTestCases" j ON j."A" = c."id" AND j."B" = p."suiteId"
    JOIN "TestSuite" s ON s."id" = j."B" AND s."targetProjectId" = p."targetProjectId"
      AND s."moduleId" = p."moduleId" AND s."archivedAt" IS NULL
    WHERE p."digest" = NEW."proofDigest" AND p."targetProjectId" = NEW."targetProjectId"
      AND p."draftId" = NEW."draftId" AND p."draftVersion" = NEW."draftVersion" AND p."suiteId" = NEW."suiteId"
 )
BEGIN SELECT RAISE(ABORT, 'First publication V2 receipt scope refused'); END;

CREATE TRIGGER "ScenarioDraftPublicationReceiptV2_no_replace"
BEFORE INSERT ON "ScenarioDraftPublicationReceiptV2"
WHEN EXISTS (SELECT 1 FROM "ScenarioDraftPublicationReceiptV2" r WHERE r."id" = NEW."id"
    OR r."proofDigest" = NEW."proofDigest" OR r."testCaseId" = NEW."testCaseId"
    OR (r."targetProjectId" = NEW."targetProjectId" AND (r."requestId" = NEW."requestId"
        OR (r."draftId" = NEW."draftId" AND r."draftVersion" = NEW."draftVersion"))))
BEGIN SELECT RAISE(ABORT, 'First publication V2 receipt is append-only'); END;

CREATE TRIGGER "FirstPublicationProofV2_no_update" BEFORE UPDATE ON "FirstPublicationProofV2"
BEGIN SELECT RAISE(ABORT, 'First publication V2 proof is append-only'); END;
CREATE TRIGGER "FirstPublicationProofV2_no_delete" BEFORE DELETE ON "FirstPublicationProofV2"
BEGIN SELECT RAISE(ABORT, 'First publication V2 proof is append-only'); END;
CREATE TRIGGER "ScenarioDraftPublicationReceiptV2_no_update" BEFORE UPDATE ON "ScenarioDraftPublicationReceiptV2"
BEGIN SELECT RAISE(ABORT, 'First publication V2 receipt is append-only'); END;
CREATE TRIGGER "ScenarioDraftPublicationReceiptV2_no_delete" BEFORE DELETE ON "ScenarioDraftPublicationReceiptV2"
BEGIN SELECT RAISE(ABORT, 'First publication V2 receipt is append-only'); END;
