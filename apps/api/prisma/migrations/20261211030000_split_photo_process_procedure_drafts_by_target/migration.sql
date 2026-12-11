ALTER TABLE "PhotoProcessProcedureDraft" ADD COLUMN "shootingTarget" VARCHAR(200);

CREATE UNIQUE INDEX "PhotoProcessProcedureDraft_partNumber_shootingTarget_key"
ON "PhotoProcessProcedureDraft"("partNumber", "shootingTarget");
