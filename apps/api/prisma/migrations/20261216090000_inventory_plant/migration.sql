ALTER TABLE "InventoryShelf" ADD COLUMN "plant" TEXT NOT NULL DEFAULT 'mishima'
  CHECK ("plant" IN ('mishima', 'sendai'));
ALTER TABLE "InventoryImportPayload" ADD COLUMN "plant" TEXT NOT NULL DEFAULT 'mishima'
  CHECK ("plant" IN ('mishima', 'sendai'));

CREATE UNIQUE INDEX "InventoryShelf_plant_area_shelfNumber_key" ON "InventoryShelf" ("plant", "area", "shelfNumber");
CREATE UNIQUE INDEX "InventoryImportPayload_plant_contentHash_key" ON "InventoryImportPayload" ("plant", "contentHash");
DROP INDEX "InventoryShelf_area_shelfNumber_key";
DROP INDEX "InventoryImportPayload_contentHash_key";
