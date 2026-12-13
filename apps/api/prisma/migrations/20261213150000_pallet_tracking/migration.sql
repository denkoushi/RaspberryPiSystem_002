-- CreateEnum
CREATE TYPE "PalletTrackingSourceKind" AS ENUM ('rtsp', 'http_jpeg');

-- CreateEnum
CREATE TYPE "PalletTrackingFrameStatus" AS ENUM ('pending', 'analyzed', 'skipped', 'failed');

-- CreateEnum
CREATE TYPE "PalletTrackingObjectState" AS ENUM ('active', 'lost');

-- CreateTable
CREATE TABLE "pallet_tracking_cameras" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sourceKind" "PalletTrackingSourceKind" NOT NULL,
    "addressCiphertext" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "intervalSec" INTEGER NOT NULL DEFAULT 5,
    "floorCalibration" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "lastCaptureAt" TIMESTAMP(3),
    "lastErrorCode" TEXT,
    "lastErrorAt" TIMESTAMP(3),

    CONSTRAINT "pallet_tracking_cameras_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pallet_tracking_frames" (
    "id" TEXT NOT NULL,
    "cameraId" TEXT NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "fileKey" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "status" "PalletTrackingFrameStatus" NOT NULL DEFAULT 'pending',
    "analyzedAt" TIMESTAMP(3),

    CONSTRAINT "pallet_tracking_frames_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pallet_tracking_objects" (
    "id" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "cameraId" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "lastBox" JSONB NOT NULL,
    "lastXmm" DOUBLE PRECISION,
    "lastYmm" DOUBLE PRECISION,
    "embedding" BYTEA NOT NULL,
    "hits" INTEGER NOT NULL DEFAULT 1,
    "confirmed" BOOLEAN NOT NULL DEFAULT false,
    "state" "PalletTrackingObjectState" NOT NULL DEFAULT 'active',

    CONSTRAINT "pallet_tracking_objects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pallet_tracking_detections" (
    "id" TEXT NOT NULL,
    "frameId" TEXT NOT NULL,
    "cameraId" TEXT NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "objectId" TEXT,
    "box" JSONB NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "load" DOUBLE PRECISION NOT NULL,
    "xMm" DOUBLE PRECISION,
    "yMm" DOUBLE PRECISION,

    CONSTRAINT "pallet_tracking_detections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pallet_tracking_cameras_name_key" ON "pallet_tracking_cameras"("name");

-- CreateIndex
CREATE INDEX "pallet_tracking_frames_cameraId_capturedAt_idx" ON "pallet_tracking_frames"("cameraId", "capturedAt");

-- CreateIndex
CREATE INDEX "pallet_tracking_frames_status_capturedAt_idx" ON "pallet_tracking_frames"("status", "capturedAt");

-- CreateIndex
CREATE UNIQUE INDEX "pallet_tracking_objects_seq_key" ON "pallet_tracking_objects"("seq");

-- CreateIndex
CREATE INDEX "pallet_tracking_objects_cameraId_lastSeenAt_idx" ON "pallet_tracking_objects"("cameraId", "lastSeenAt");

-- CreateIndex
CREATE INDEX "pallet_tracking_detections_capturedAt_idx" ON "pallet_tracking_detections"("capturedAt");

-- CreateIndex
CREATE INDEX "pallet_tracking_detections_objectId_capturedAt_idx" ON "pallet_tracking_detections"("objectId", "capturedAt");

-- CreateIndex
CREATE INDEX "pallet_tracking_detections_frameId_idx" ON "pallet_tracking_detections"("frameId");

-- AddForeignKey
ALTER TABLE "pallet_tracking_frames" ADD CONSTRAINT "pallet_tracking_frames_cameraId_fkey" FOREIGN KEY ("cameraId") REFERENCES "pallet_tracking_cameras"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pallet_tracking_objects" ADD CONSTRAINT "pallet_tracking_objects_cameraId_fkey" FOREIGN KEY ("cameraId") REFERENCES "pallet_tracking_cameras"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pallet_tracking_detections" ADD CONSTRAINT "pallet_tracking_detections_frameId_fkey" FOREIGN KEY ("frameId") REFERENCES "pallet_tracking_frames"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pallet_tracking_detections" ADD CONSTRAINT "pallet_tracking_detections_cameraId_fkey" FOREIGN KEY ("cameraId") REFERENCES "pallet_tracking_cameras"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pallet_tracking_detections" ADD CONSTRAINT "pallet_tracking_detections_objectId_fkey" FOREIGN KEY ("objectId") REFERENCES "pallet_tracking_objects"("id") ON DELETE SET NULL ON UPDATE CASCADE;
