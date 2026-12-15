ALTER TABLE "pallet_tracking_frames" ADD COLUMN "people_masked_at" TIMESTAMP(3);

CREATE TABLE "pallet_tracking_people" (
    "id" TEXT NOT NULL,
    "frameId" TEXT NOT NULL,
    "cameraId" TEXT NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "box" JSONB NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "keypoints" JSONB NOT NULL,
    CONSTRAINT "pallet_tracking_people_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pallet_tracking_people_frameId_fkey" FOREIGN KEY ("frameId")
        REFERENCES "pallet_tracking_frames"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "pallet_tracking_people_frameId_idx" ON "pallet_tracking_people"("frameId");
CREATE INDEX "pallet_tracking_people_cameraId_capturedAt_idx" ON "pallet_tracking_people"("cameraId", "capturedAt");
