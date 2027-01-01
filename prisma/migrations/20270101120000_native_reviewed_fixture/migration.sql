CREATE TABLE "EngineNativeFixture" (
    "targetProjectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "bytes" BLOB NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("targetProjectId", "name", "sha256"),
    CONSTRAINT "EngineNativeFixture_targetProjectId_fkey" FOREIGN KEY ("targetProjectId") REFERENCES "TargetProject" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE "ReportStep" ADD COLUMN "nativeDiagnosticJson" TEXT;
