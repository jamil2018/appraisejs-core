ALTER TABLE "EngineNativeQualificationReceipt" ADD COLUMN "ownedProcessGroupId" INTEGER;
ALTER TABLE "EngineNativeQualificationReceipt" ADD COLUMN "cancellationRequestedAt" DATETIME;
ALTER TABLE "EngineNativeQualificationReceipt" ADD COLUMN "cancelledAt" DATETIME;
