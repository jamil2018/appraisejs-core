-- Historical browser drafts used only Playwright. Retain their exact reviewed manifest and receipt.
ALTER TABLE "StepDefinitionDraftArtifact" ADD COLUMN "automationFramework" TEXT
  CHECK ("automationFramework" IS NULL OR "automationFramework" IN ('PLAYWRIGHT','SELENIUM'));
UPDATE "StepDefinitionDraftArtifact" SET "automationFramework"='PLAYWRIGHT'
WHERE json_extract("manifestJson", '$.runtime')='browser';
