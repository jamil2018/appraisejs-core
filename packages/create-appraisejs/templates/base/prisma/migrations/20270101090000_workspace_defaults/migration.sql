-- Preferences are defaults, never authority for an approved run or Journey.
CREATE TABLE "WorkspaceDefaults" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "payload" TEXT NOT NULL,
  "updatedAt" DATETIME NOT NULL
);
CREATE TABLE "ProjectDefaults" (
  "targetProjectId" TEXT NOT NULL PRIMARY KEY,
  "payload" TEXT NOT NULL,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "ProjectDefaults_targetProjectId_fkey" FOREIGN KEY ("targetProjectId") REFERENCES "TargetProject" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
