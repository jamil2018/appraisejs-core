CREATE TABLE "ProjectUnderstanding" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "targetProjectId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "statement" TEXT NOT NULL,
    "route" TEXT,
    CONSTRAINT "ProjectUnderstanding_targetProjectId_fkey" FOREIGN KEY ("targetProjectId") REFERENCES "TargetProject" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ProjectUnderstanding_targetProjectId_id_key" ON "ProjectUnderstanding"("targetProjectId", "id");

CREATE TABLE "UnderstandingSource" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "targetProjectId" TEXT NOT NULL,
    "understandingId" TEXT NOT NULL,
    "journeyId" TEXT NOT NULL,
    "analysisId" TEXT NOT NULL,
    "discoveryId" TEXT,
    "anchor" TEXT NOT NULL,
    "label" TEXT,
    "featuresJson" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UnderstandingSource_targetProjectId_understandingId_fkey" FOREIGN KEY ("targetProjectId", "understandingId") REFERENCES "ProjectUnderstanding" ("targetProjectId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "UnderstandingSource_targetProjectId_journeyId_anchor_idx" ON "UnderstandingSource"("targetProjectId", "journeyId", "anchor");
CREATE INDEX "UnderstandingSource_targetProjectId_understandingId_idx" ON "UnderstandingSource"("targetProjectId", "understandingId");
