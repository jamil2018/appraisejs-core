CREATE TABLE "JourneyStageVersion" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "targetProjectId" TEXT NOT NULL REFERENCES "TargetProject"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "stageKey" TEXT NOT NULL,
  "version" INTEGER NOT NULL CHECK ("version" > 0),
  "insertionPoint" TEXT NOT NULL CHECK ("insertionPoint" IN ('BEFORE_EXECUTION', 'AFTER_RESULTS')),
  "definitionJson" TEXT NOT NULL,
  "definitionHash" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "JourneyStageVersion_targetProjectId_stageKey_version_key" ON "JourneyStageVersion"("targetProjectId", "stageKey", "version");
CREATE UNIQUE INDEX "JourneyStageVersion_id_targetProjectId_insertionPoint_key" ON "JourneyStageVersion"("id", "targetProjectId", "insertionPoint");

CREATE TABLE "JourneyStagePin" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "targetProjectId" TEXT NOT NULL,
  "journeyId" TEXT NOT NULL,
  "insertionPoint" TEXT NOT NULL,
  "stageVersionId" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("journeyId", "targetProjectId") REFERENCES "QualityJourney"("id", "targetProjectId") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("stageVersionId","targetProjectId","insertionPoint") REFERENCES "JourneyStageVersion"("id","targetProjectId","insertionPoint") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "JourneyStagePin_journeyId_insertionPoint_key" ON "JourneyStagePin"("journeyId","insertionPoint");
CREATE TRIGGER "JourneyStageVersion_immutable" BEFORE UPDATE ON "JourneyStageVersion"
BEGIN SELECT RAISE(ABORT,'Published Journey stage versions are immutable'); END;
CREATE TRIGGER "JourneyStagePin_immutable" BEFORE UPDATE ON "JourneyStagePin"
BEGIN SELECT RAISE(ABORT,'Pinned Journey stage versions are immutable'); END;
