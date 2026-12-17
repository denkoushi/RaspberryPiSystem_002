CREATE TABLE "JigType" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" VARCHAR(60) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "JigType_code_key" ON "JigType"("code");

CREATE TABLE "JigSetupCamera" (
    "resourceCd" VARCHAR(20) NOT NULL PRIMARY KEY,
    "cameraId" TEXT NOT NULL REFERENCES "pallet_tracking_cameras"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "JigPlacementDraft" (
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clientDeviceId" TEXT NOT NULL PRIMARY KEY,
    "photoId" TEXT NOT NULL,
    "fileKey" TEXT NOT NULL,
    "cameraId" TEXT NOT NULL,
    "fhincd" VARCHAR(120) NOT NULL,
    "resourceCd" VARCHAR(20) NOT NULL,
    "palletNo" INTEGER NOT NULL
);
CREATE UNIQUE INDEX "JigPlacementDraft_photoId_key" ON "JigPlacementDraft"("photoId");

CREATE TABLE "JigPlacement" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "fhincd" VARCHAR(120) NOT NULL,
    "resourceCd" VARCHAR(20) NOT NULL,
    "palletNo" INTEGER NOT NULL,
    "cameraId" TEXT NOT NULL,
    "fileKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "JigPlacement_fhincd_resourceCd_palletNo_key" ON "JigPlacement"("fhincd", "resourceCd", "palletNo");

CREATE TABLE "JigPlacementSlot" (
    "placementId" TEXT NOT NULL REFERENCES "JigPlacement"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "position" INTEGER NOT NULL,
    "jigTypeId" TEXT NOT NULL REFERENCES "JigType"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "x" DOUBLE PRECISION NOT NULL,
    "y" DOUBLE PRECISION NOT NULL,
    "width" DOUBLE PRECISION NOT NULL,
    "height" DOUBLE PRECISION NOT NULL,
    "angle" INTEGER NOT NULL CHECK ("angle" IN (0, 90, 180, 270)),
    PRIMARY KEY ("placementId", "position"),
    CHECK ("x" >= 0 AND "y" >= 0 AND "width" > 0 AND "height" > 0
        AND "x" + "width" <= 1 AND "y" + "height" <= 1)
);
