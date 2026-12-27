-- Existing shared drafts and search receipts retain their original scope.
ALTER TABLE "StepDefinitionDraft" ADD COLUMN "targetProjectId" TEXT REFERENCES "TargetProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StepDefinitionSearchReceipt" ADD COLUMN "targetProjectId" TEXT REFERENCES "TargetProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "StepDefinitionDraft_targetProjectId_idx" ON "StepDefinitionDraft"("targetProjectId");
CREATE INDEX "StepDefinitionSearchReceipt_targetProjectId_idx" ON "StepDefinitionSearchReceipt"("targetProjectId");
