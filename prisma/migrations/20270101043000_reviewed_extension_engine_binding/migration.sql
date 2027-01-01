-- Existing browser extension publishing was Playwright-only. Preserve original
-- reviewed source, compiled bytes, hashes, and historical publication metadata.
ALTER TABLE "StepReviewedExtension" ADD COLUMN "automationFramework" TEXT
  CHECK ("automationFramework" IS NULL OR "automationFramework" IN ('PLAYWRIGHT','SELENIUM'));
UPDATE "StepReviewedExtension" SET "automationFramework"='PLAYWRIGHT' WHERE "runtime"='browser';
