BEGIN;

CREATE TABLE "StocktakeSetting" (
    "key" VARCHAR(40) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StocktakeSetting_pkey" PRIMARY KEY ("key")
);

COMMIT;
