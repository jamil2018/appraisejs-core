-- Widen the existing engine choice without changing any historical project, test, or run.
-- Do not expose unqualified engines to the existing Cucumber execution path.
PRAGMA foreign_keys=OFF;
PRAGMA legacy_alter_table=ON;
BEGIN TRANSACTION;
ALTER TABLE "TargetProject" RENAME TO "old_TargetProject";
CREATE TABLE "TargetProject" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kind" TEXT NOT NULL,
    "canonicalIdentity" TEXT NOT NULL,
    "canonicalPath" TEXT,
    "normalizedRemoteOrigin" TEXT,
    "displayName" TEXT NOT NULL,
    "description" TEXT,
    "packageName" TEXT,
    "packageManager" TEXT,
    "packageJson" TEXT,
    "fingerprint" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "lastDetectedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "automationFramework" TEXT CHECK ("automationFramework" IS NULL OR "automationFramework" IN ('PLAYWRIGHT','SELENIUM'))
);
INSERT INTO "TargetProject" ("id","kind","canonicalIdentity","canonicalPath","normalizedRemoteOrigin","displayName","description","packageName","packageManager","packageJson","fingerprint","createdAt","updatedAt","lastDetectedAt","automationFramework")
SELECT "id","kind","canonicalIdentity","canonicalPath","normalizedRemoteOrigin","displayName","description","packageName","packageManager","packageJson","fingerprint","createdAt","updatedAt","lastDetectedAt","automationFramework" FROM "old_TargetProject";
DROP TABLE "old_TargetProject";
CREATE UNIQUE INDEX "TargetProject_canonicalIdentity_key" ON "TargetProject"("canonicalIdentity");
CREATE UNIQUE INDEX "TargetProject_fingerprint_key" ON "TargetProject"("fingerprint");
CREATE INDEX "TargetProject_displayName_idx" ON "TargetProject"("displayName");
CREATE INDEX "TargetProject_canonicalPath_idx" ON "TargetProject"("canonicalPath");
CREATE INDEX "TargetProject_normalizedRemoteOrigin_idx" ON "TargetProject"("normalizedRemoteOrigin");
CREATE INDEX "TargetProject_fingerprint_idx" ON "TargetProject"("fingerprint");
CREATE TRIGGER "CoverageDecision_project_history" BEFORE DELETE ON "TargetProject"
WHEN EXISTS (SELECT 1 FROM "CoverageDecision" WHERE targetProjectId=OLD.id)
BEGIN SELECT RAISE(ABORT, 'Project has retained coverage history'); END;
COMMIT;
PRAGMA legacy_alter_table=OFF;
PRAGMA foreign_keys=ON;
