ALTER TABLE "ClientDevice"
  ADD COLUMN "selfInspectionNameAuthEnabled" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "SelfInspectionMeasurementActorAuthentication"
  ALTER COLUMN "employeeNfcTagUidSnapshot" DROP NOT NULL;
