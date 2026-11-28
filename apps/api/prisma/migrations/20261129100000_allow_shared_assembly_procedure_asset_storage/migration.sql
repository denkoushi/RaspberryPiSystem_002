-- 複数の行が同じ storageKey を指せるようにする。先に通常の index を作ってから unique を落とす。
CREATE INDEX "AssemblyProcedureAsset_storageKey_idx" ON "AssemblyProcedureAsset"("storageKey");
DROP INDEX "AssemblyProcedureAsset_storageKey_key";
