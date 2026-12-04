CREATE TABLE "AuthoringScenarioDraft" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "targetProjectId" TEXT NOT NULL,
    "suiteId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "createHash" TEXT NOT NULL,
    "contentJson" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AuthoringScenarioDraft_targetProjectId_fkey"
      FOREIGN KEY ("targetProjectId") REFERENCES "TargetProject" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "AuthoringScenarioDraft_targetProjectId_requestId_key"
    ON "AuthoringScenarioDraft"("targetProjectId", "requestId");
CREATE INDEX "AuthoringScenarioDraft_targetProjectId_suiteId_updatedAt_idx"
    ON "AuthoringScenarioDraft"("targetProjectId", "suiteId", "updatedAt");
