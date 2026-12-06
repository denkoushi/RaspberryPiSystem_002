BEGIN;

ALTER TABLE "StocktakeTarget"
    ALTER COLUMN "fseiban" DROP NOT NULL,
    ALTER COLUMN "fhincd" DROP NOT NULL,
    ALTER COLUMN "partName" DROP NOT NULL,
    ADD COLUMN "countedQuantity" INTEGER,
    ADD COLUMN "listed" BOOLEAN NOT NULL DEFAULT false;

UPDATE "StocktakeTarget" SET "listed" = true;

DROP INDEX "StocktakeTarget_fseiban_fhincd_key";
CREATE INDEX "StocktakeTarget_fseiban_fhincd_idx" ON "StocktakeTarget"("fseiban", "fhincd");

COMMIT;
