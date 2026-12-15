CREATE TABLE "pallet_tracking_part_links" (
    "id" TEXT NOT NULL,
    "siteKey" TEXT NOT NULL,
    "objectId" TEXT NOT NULL,
    "partKey" TEXT NOT NULL,
    "seiban" TEXT NOT NULL,
    "partName" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pallet_tracking_part_links_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "pallet_tracking_part_links_siteKey_objectId_partKey_key" ON "pallet_tracking_part_links"("siteKey", "objectId", "partKey");
CREATE INDEX "pallet_tracking_part_links_siteKey_objectId_createdAt_idx" ON "pallet_tracking_part_links"("siteKey", "objectId", "createdAt");

ALTER TABLE "pallet_tracking_part_links" ADD CONSTRAINT "pallet_tracking_part_links_objectId_fkey" FOREIGN KEY ("objectId") REFERENCES "pallet_tracking_objects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
