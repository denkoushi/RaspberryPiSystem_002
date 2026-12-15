CREATE TABLE "pallet_tracking_part_links" (
    "id" TEXT NOT NULL,
    "objectId" TEXT NOT NULL,
    "partKey" TEXT NOT NULL,
    "seiban" TEXT NOT NULL,
    "partName" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pallet_tracking_part_links_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "pallet_tracking_part_links_objectId_partKey_key" ON "pallet_tracking_part_links"("objectId", "partKey");

ALTER TABLE "pallet_tracking_part_links" ADD CONSTRAINT "pallet_tracking_part_links_objectId_fkey" FOREIGN KEY ("objectId") REFERENCES "pallet_tracking_objects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
