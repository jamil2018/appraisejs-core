ALTER TABLE "QualityJourneyWorkAttempt" ADD COLUMN "managedWorkerPoolDispatch" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "QualityJourneyManagedWorkerSlot" (
  "id" INTEGER NOT NULL PRIMARY KEY CHECK ("id" BETWEEN 1 AND 3),
  "reservationId" TEXT,
  "journeyId" TEXT,
  "targetProjectId" TEXT,
  "attemptId" TEXT,
  "setupExpiresAt" DATETIME,
  CONSTRAINT "QualityJourneyManagedWorkerSlot_journey_fkey"
    FOREIGN KEY ("journeyId", "targetProjectId") REFERENCES "QualityJourney" ("id", "targetProjectId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "QualityJourneyManagedWorkerSlot_attempt_fkey"
    FOREIGN KEY ("attemptId") REFERENCES "QualityJourneyWorkAttempt" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (
    ("reservationId" IS NULL AND "journeyId" IS NULL AND "targetProjectId" IS NULL AND "attemptId" IS NULL AND "setupExpiresAt" IS NULL)
    OR ("reservationId" IS NOT NULL AND "journeyId" IS NOT NULL AND "targetProjectId" IS NOT NULL
      AND (("attemptId" IS NULL AND "setupExpiresAt" IS NOT NULL) OR ("attemptId" IS NOT NULL AND "setupExpiresAt" IS NULL)))
  )
);

CREATE UNIQUE INDEX "QualityJourneyManagedWorkerSlot_reservationId_key" ON "QualityJourneyManagedWorkerSlot" ("reservationId");
CREATE UNIQUE INDEX "QualityJourneyManagedWorkerSlot_journeyId_key" ON "QualityJourneyManagedWorkerSlot" ("journeyId");
CREATE UNIQUE INDEX "QualityJourneyManagedWorkerSlot_attemptId_key" ON "QualityJourneyManagedWorkerSlot" ("attemptId");
CREATE UNIQUE INDEX "QualityJourneyManagedWorkerSlot_journeyId_targetProjectId_key" ON "QualityJourneyManagedWorkerSlot" ("journeyId", "targetProjectId");

INSERT INTO "QualityJourneyManagedWorkerSlot" ("id") VALUES (1), (2), (3);

CREATE TABLE "QualityJourneyManagedWorkerWait" (
  "journeyId" TEXT NOT NULL PRIMARY KEY,
  "targetProjectId" TEXT NOT NULL,
  "expectedStateHash" TEXT NOT NULL,
  "queuedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "QualityJourneyManagedWorkerWait_journey_fkey"
    FOREIGN KEY ("journeyId", "targetProjectId") REFERENCES "QualityJourney" ("id", "targetProjectId") ON DELETE CASCADE ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "QualityJourneyManagedWorkerWait_journeyId_targetProjectId_key" ON "QualityJourneyManagedWorkerWait" ("journeyId", "targetProjectId");
CREATE INDEX "QualityJourneyManagedWorkerWait_queuedAt_journeyId_idx" ON "QualityJourneyManagedWorkerWait" ("queuedAt", "journeyId");
