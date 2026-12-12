CREATE TABLE "JourneyTemplateVersion" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "targetProjectId" TEXT NOT NULL,
  "templateKey" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "beforeStageVersionId" TEXT,
  "afterStageVersionId" TEXT,
  "archived" BOOLEAN NOT NULL DEFAULT false,
  FOREIGN KEY ("targetProjectId") REFERENCES "TargetProject" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "JourneyTemplateVersion_id_targetProjectId_key" ON "JourneyTemplateVersion" ("id","targetProjectId");
CREATE UNIQUE INDEX "JourneyTemplateVersion_targetProjectId_templateKey_version_key" ON "JourneyTemplateVersion" ("targetProjectId","templateKey","version");

CREATE TABLE "JourneyTemplateSelection" (
  "journeyId" TEXT NOT NULL PRIMARY KEY,
  "targetProjectId" TEXT NOT NULL,
  "templateVersionId" TEXT NOT NULL,
  FOREIGN KEY ("journeyId","targetProjectId") REFERENCES "QualityJourney" ("id","targetProjectId") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("templateVersionId","targetProjectId") REFERENCES "JourneyTemplateVersion" ("id","targetProjectId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "JourneyTemplateSelection_journeyId_targetProjectId_key" ON "JourneyTemplateSelection" ("journeyId","targetProjectId");
