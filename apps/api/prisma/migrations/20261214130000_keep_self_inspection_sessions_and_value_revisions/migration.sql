-- AlterTable
ALTER TABLE "SelfInspectionSession" ADD COLUMN "supersededAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "SelfInspectionMeasurementValueRevision" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "mode" "SelfInspectionMeasurementActorMode" NOT NULL,
    "entryIndex" INTEGER NOT NULL,
    "templateItemId" TEXT NOT NULL,
    "previousValue" DECIMAL(18,6),
    "previousJudgementResult" "InspectionResult",
    "previousReviewStatus" "SelfInspectionMeasurementReviewStatus",
    "previousFinalReviewStatus" TEXT,
    "previousApprovedAt" TIMESTAMP(3),
    "previousApprovedByUserId" TEXT,
    "previousApprovedByUsername" TEXT,
    "previousApprovalComment" TEXT,
    "previousOutOfToleranceAcknowledgedAt" TIMESTAMP(3),
    "newValue" DECIMAL(18,6),
    "newJudgementResult" "InspectionResult",
    "sequence" BIGSERIAL NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL,
    "authenticationId" TEXT,
    "paperOcrReviewId" TEXT,
    "employeeNameSnapshot" TEXT,

    CONSTRAINT "SelfInspectionMeasurementValueRevision_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SelfInspectionValueRevision_source_check" CHECK (
        ("authenticationId" IS NOT NULL) <> ("paperOcrReviewId" IS NOT NULL)
    )
);

-- CreateIndex
CREATE UNIQUE INDEX "SelfInspectionMeasurementValueRevision_sequence_key" ON "SelfInspectionMeasurementValueRevision"("sequence");

-- CreateIndex
CREATE INDEX "SelfInspectionValueRevision_idx_history" ON "SelfInspectionMeasurementValueRevision"("sessionId", "mode", "entryIndex", "templateItemId", "sequence");

-- CreateIndex
CREATE INDEX "SelfInspectionValueRevision_idx_auth" ON "SelfInspectionMeasurementValueRevision"("authenticationId");

-- CreateIndex
CREATE INDEX "SelfInspectionValueRevision_idx_paper" ON "SelfInspectionMeasurementValueRevision"("paperOcrReviewId");

-- CreateIndex
CREATE INDEX "SelfInspectionValueRevision_idx_item" ON "SelfInspectionMeasurementValueRevision"("templateItemId");

-- AddForeignKey
ALTER TABLE "SelfInspectionMeasurementValueRevision" ADD CONSTRAINT "SelfInspectionMeasurementValueRevision_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "SelfInspectionSession"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SelfInspectionMeasurementValueRevision" ADD CONSTRAINT "SelfInspectionMeasurementValueRevision_templateItemId_fkey" FOREIGN KEY ("templateItemId") REFERENCES "PartMeasurementTemplateItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SelfInspectionMeasurementValueRevision" ADD CONSTRAINT "SelfInspectionMeasurementValueRevision_authenticationId_fkey" FOREIGN KEY ("authenticationId") REFERENCES "SelfInspectionMeasurementActorAuthentication"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SelfInspectionMeasurementValueRevision" ADD CONSTRAINT "SelfInspectionMeasurementValueRevision_paperOcrReviewId_fkey" FOREIGN KEY ("paperOcrReviewId") REFERENCES "SelfInspectionPaperOcrReview"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
