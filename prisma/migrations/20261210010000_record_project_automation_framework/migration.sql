-- Historical projects keep their existing runner lineage until it can be established explicitly.
ALTER TABLE "TargetProject" ADD COLUMN "automationFramework" TEXT
  CHECK ("automationFramework" IS NULL OR "automationFramework" = 'PLAYWRIGHT');
