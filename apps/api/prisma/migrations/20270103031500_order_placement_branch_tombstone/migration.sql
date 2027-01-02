-- AlterTable
ALTER TABLE "OrderPlacementEvent" ADD COLUMN "is_stale" BOOLEAN;

-- CreateTable
CREATE TABLE "OrderPlacementBranchTombstone" (
    "manufacturingOrderBarcodeRaw" TEXT NOT NULL,
    "branchNo" INTEGER NOT NULL,
    "deletedAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrderPlacementBranchTombstone_pkey" PRIMARY KEY ("manufacturingOrderBarcodeRaw","branchNo")
);

-- CreateIndex
CREATE INDEX "OrderPlacementBranchTombstone_manufacturingOrderBarcodeRaw_idx" ON "OrderPlacementBranchTombstone"("manufacturingOrderBarcodeRaw");
