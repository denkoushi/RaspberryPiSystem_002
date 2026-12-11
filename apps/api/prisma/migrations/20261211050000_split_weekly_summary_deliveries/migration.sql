ALTER TYPE "WeeklySummaryDeliveryStatus" ADD VALUE 'SKIPPED';

ALTER TABLE "WeeklySummaryDelivery"
    ADD COLUMN "kind" VARCHAR(40) NOT NULL DEFAULT 'default',
    ADD COLUMN "documentCount" INTEGER,
    ADD COLUMN "zipByteSize" INTEGER,
    DROP CONSTRAINT "WeeklySummaryDelivery_pkey",
    ADD CONSTRAINT "WeeklySummaryDelivery_pkey" PRIMARY KEY ("kind", "periodEnd");
