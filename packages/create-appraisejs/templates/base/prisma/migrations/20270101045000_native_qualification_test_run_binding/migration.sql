ALTER TABLE "EngineNativeQualificationReceipt" ADD COLUMN "testRunId" TEXT REFERENCES "TestRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE UNIQUE INDEX "EngineNativeQualificationReceipt_testRunId_key" ON "EngineNativeQualificationReceipt"("testRunId");
ALTER TABLE "EngineNativeQualificationReceipt" ADD COLUMN "caseTitle" TEXT;
