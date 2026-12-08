CREATE TYPE "WeeklySummaryDeliveryStatus" AS ENUM ('SENDING', 'SENT', 'FAILED');

CREATE TABLE "WeeklySummaryDelivery" (
    "periodEnd" DATE NOT NULL,
    "status" "WeeklySummaryDeliveryStatus" NOT NULL,
    "recipients" TEXT[],
    "gmailMessageId" TEXT,
    "pdfSha256" CHAR(64) NOT NULL,
    "jsonSha256" CHAR(64) NOT NULL,
    "pageCount" INTEGER NOT NULL,
    "pdfByteSize" INTEGER NOT NULL,
    "jsonByteSize" INTEGER NOT NULL,
    "attemptCount" INTEGER NOT NULL DEFAULT 1,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WeeklySummaryDelivery_pkey" PRIMARY KEY ("periodEnd")
);

CREATE INDEX "WeeklySummaryDelivery_status_updatedAt_idx" ON "WeeklySummaryDelivery"("status", "updatedAt");
