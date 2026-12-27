-- Ordinary human Authoring publication is independent of signed first-publication evidence.
CREATE TABLE "AuthoringScenarioPublication" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "targetProjectId" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL CHECK(length("requestHash") = 64 AND "requestHash" NOT GLOB '*[^0-9a-f]*'),
  "draftId" TEXT NOT NULL,
  "draftVersion" INTEGER NOT NULL CHECK(typeof("draftVersion") = 'integer' AND "draftVersion" >= 1),
  "suiteId" TEXT NOT NULL,
  "reviewHash" TEXT NOT NULL CHECK(length("reviewHash") = 64 AND "reviewHash" NOT GLOB '*[^0-9a-f]*'),
  "testCaseId" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AuthoringScenarioPublication_targetProjectId_fkey" FOREIGN KEY ("targetProjectId") REFERENCES "TargetProject" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "AuthoringScenarioPublication_testCaseId_key" ON "AuthoringScenarioPublication" ("testCaseId");
CREATE UNIQUE INDEX "AuthoringScenarioPublication_targetProjectId_requestId_key" ON "AuthoringScenarioPublication" ("targetProjectId", "requestId");
CREATE UNIQUE INDEX "AuthoringScenarioPublication_targetProjectId_draftId_key" ON "AuthoringScenarioPublication" ("targetProjectId", "draftId");
CREATE UNIQUE INDEX "AuthoringScenarioPublication_targetProjectId_draftId_draftVersion_key" ON "AuthoringScenarioPublication" ("targetProjectId", "draftId", "draftVersion");

CREATE TRIGGER "AuthoringScenarioPublication_insert_scope"
BEFORE INSERT ON "AuthoringScenarioPublication"
WHEN NOT EXISTS (
  SELECT 1 FROM "AuthoringScenarioDraft" d
  JOIN "TestSuite" s ON s."id"=d."suiteId" AND s."targetProjectId"=d."targetProjectId" AND s."archivedAt" IS NULL
  JOIN "Module" m ON m."id"=s."moduleId" AND m."targetProjectId"=s."targetProjectId" AND m."archivedAt" IS NULL
  JOIN "TestCase" c ON c."id"=NEW."testCaseId" AND c."targetProjectId"=d."targetProjectId" AND c."archivedAt" IS NULL
  JOIN "_TestSuiteTestCases" j ON j."A"=c."id" AND j."B"=s."id"
  WHERE d."id"=NEW."draftId" AND d."targetProjectId"=NEW."targetProjectId"
    AND d."version"=NEW."draftVersion" AND s."id"=NEW."suiteId"
)
BEGIN SELECT RAISE(ABORT, 'Authoring publication scope refused'); END;

CREATE TRIGGER "AuthoringScenarioPublication_no_replace"
BEFORE INSERT ON "AuthoringScenarioPublication"
WHEN EXISTS (SELECT 1 FROM "AuthoringScenarioPublication" r
  WHERE r."id"=NEW."id" OR r."testCaseId"=NEW."testCaseId"
    OR (r."targetProjectId"=NEW."targetProjectId" AND (r."requestId"=NEW."requestId" OR r."draftId"=NEW."draftId")))
BEGIN SELECT RAISE(ABORT, 'Authoring publication is append-only'); END;
CREATE TRIGGER "AuthoringScenarioPublication_no_update" BEFORE UPDATE ON "AuthoringScenarioPublication"
BEGIN SELECT RAISE(ABORT, 'Authoring publication is append-only'); END;
CREATE TRIGGER "AuthoringScenarioPublication_no_delete" BEFORE DELETE ON "AuthoringScenarioPublication"
WHEN EXISTS (SELECT 1 FROM "TargetProject" p WHERE p."id"=OLD."targetProjectId")
BEGIN SELECT RAISE(ABORT, 'Authoring publication is append-only'); END;

CREATE TRIGGER "AuthoringScenarioDraft_published_no_update" BEFORE UPDATE ON "AuthoringScenarioDraft"
WHEN EXISTS (SELECT 1 FROM "AuthoringScenarioPublication" r
  WHERE r."targetProjectId"=OLD."targetProjectId" AND r."draftId"=OLD."id")
BEGIN SELECT RAISE(ABORT, 'Published Authoring draft is read-only'); END;
