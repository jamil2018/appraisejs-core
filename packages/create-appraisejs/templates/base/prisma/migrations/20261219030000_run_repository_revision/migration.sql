CREATE TABLE "TestRunRepositoryRevision" (
    "testRunId" TEXT NOT NULL PRIMARY KEY,
    "rootHash" TEXT NOT NULL,
    "revision" TEXT,
    "capturedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TestRunRepositoryRevision_testRunId_fkey" FOREIGN KEY ("testRunId") REFERENCES "TestRun" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
