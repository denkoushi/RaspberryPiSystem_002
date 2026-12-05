CREATE TABLE "StocktakeTarget" (
    "id" TEXT NOT NULL,
    "machineName" TEXT,
    "fseiban" TEXT NOT NULL,
    "partName" TEXT NOT NULL,
    "quantity" INTEGER,
    "fhincd" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "shelfCodeRaw" TEXT,
    "shelfLinkedAt" TIMESTAMP(3),
    "transferOrderBarcodeRaw" TEXT,
    "actualSlipRaw" TEXT,
    "transferSlipMatch" BOOLEAN,
    "actualSlipMatch" BOOLEAN,
    "slipLinkedAt" TIMESTAMP(3),
    "updatedByClientDeviceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StocktakeTarget_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "StocktakeTargetPhoto" (
    "targetId" TEXT NOT NULL,
    "slot" INTEGER NOT NULL,
    "contentType" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StocktakeTargetPhoto_pkey" PRIMARY KEY ("targetId", "slot"),
    CONSTRAINT "StocktakeTargetPhoto_slot_check" CHECK ("slot" BETWEEN 1 AND 3),
    CONSTRAINT "StocktakeTargetPhoto_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "StocktakeTarget"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "StocktakeTarget_fseiban_fhincd_key" ON "StocktakeTarget"("fseiban", "fhincd");
