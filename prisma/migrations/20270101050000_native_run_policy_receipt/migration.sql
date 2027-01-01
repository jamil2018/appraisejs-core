-- Null preserves historical bounded native preview receipts without
-- reinterpreting them as policy-qualified.
ALTER TABLE "EngineNativeQualificationReceipt" ADD COLUMN "policyScope" TEXT;
