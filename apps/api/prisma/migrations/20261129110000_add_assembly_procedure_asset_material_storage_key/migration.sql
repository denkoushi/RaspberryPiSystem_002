-- 棚の写真から置いた行が同じファイルを共有するための印。既存の行は埋めない。
ALTER TABLE "AssemblyProcedureAsset" ADD COLUMN "materialStorageKey" TEXT;
CREATE INDEX "AssemblyProcedureAsset_materialStorageKey_idx" ON "AssemblyProcedureAsset"("materialStorageKey");
