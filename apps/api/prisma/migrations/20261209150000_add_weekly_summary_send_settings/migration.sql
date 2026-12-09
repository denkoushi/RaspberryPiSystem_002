CREATE TABLE "WeeklySummarySendSettings" (
    "key" VARCHAR(40) NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "weekday" INTEGER NOT NULL,
    "time" VARCHAR(5) NOT NULL,
    "recipients" JSONB NOT NULL,
    "scheduleEffectiveFrom" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WeeklySummarySendSettings_pkey" PRIMARY KEY ("key")
);

ALTER TABLE "WeeklySummaryDelivery" ADD COLUMN "manualRetryRequestedAt" TIMESTAMP(3);
