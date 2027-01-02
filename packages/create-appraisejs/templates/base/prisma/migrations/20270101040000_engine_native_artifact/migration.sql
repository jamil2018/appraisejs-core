-- Add immutable executable source without changing current TestRun behavior.
CREATE TABLE "EngineNativeArtifact" (
    "targetProjectId" TEXT NOT NULL,
    "artifactHash" TEXT NOT NULL,
    "engine" TEXT NOT NULL CHECK ("engine" IN ('playwright', 'selenium')),
    "planHash" TEXT NOT NULL,
    "executableHash" TEXT NOT NULL,
    "artifactJson" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("targetProjectId", "artifactHash"),
    CONSTRAINT "EngineNativeArtifact_targetProjectId_fkey" FOREIGN KEY ("targetProjectId") REFERENCES "TargetProject" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "EngineNativeArtifact_targetProjectId_engine_planHash_key" ON "EngineNativeArtifact"("targetProjectId", "engine", "planHash");
