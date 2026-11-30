CREATE TABLE "AssemblyProcedureDocumentFeedbackProposal" (
    "id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "additions" JSONB NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "ratingCount" INTEGER NOT NULL,
    "ratedThrough" TIMESTAMP(3) NOT NULL,
    "improveMissCount" INTEGER NOT NULL,
    "improveMissBefore" INTEGER NOT NULL,
    "improveMissAfter" INTEGER NOT NULL,
    "improveUsefulCount" INTEGER NOT NULL,
    "improveUsefulBefore" INTEGER NOT NULL,
    "improveUsefulAfter" INTEGER NOT NULL,
    "holdoutMissCount" INTEGER NOT NULL,
    "holdoutMissBefore" INTEGER NOT NULL,
    "holdoutMissAfter" INTEGER NOT NULL,
    "holdoutUsefulCount" INTEGER NOT NULL,
    "holdoutUsefulBefore" INTEGER NOT NULL,
    "holdoutUsefulAfter" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    CONSTRAINT "AssemblyProcedureDocumentFeedbackProposal_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AssemblyFeedbackProposal_status_check"
        CHECK ("status" IN ('PROPOSED', 'NOT_BETTER', 'NO_PROPOSAL', 'ADOPTED', 'DECLINED', 'REVERTED'))
);

CREATE TABLE "AssemblyProcedureDocumentFeedbackCase" (
    "proposalId" TEXT NOT NULL,
    "feedbackId" TEXT NOT NULL,
    "split" TEXT NOT NULL,
    "before" JSONB NOT NULL,
    "after" JSONB NOT NULL,
    "judgement" JSONB NOT NULL,
    CONSTRAINT "AssemblyFeedbackCase_pkey" PRIMARY KEY ("proposalId", "feedbackId"),
    CONSTRAINT "AssemblyFeedbackCase_split_check" CHECK ("split" IN ('improve', 'holdout'))
);

CREATE INDEX "AssemblyFeedbackProposal_rated_through_idx" ON "AssemblyProcedureDocumentFeedbackProposal"("ratedThrough");
CREATE INDEX "AssemblyFeedbackProposal_status_decided_idx" ON "AssemblyProcedureDocumentFeedbackProposal"("status", "decidedAt");
CREATE INDEX "AssemblyFeedbackCase_feedback_idx" ON "AssemblyProcedureDocumentFeedbackCase"("feedbackId");
CREATE INDEX "AssemblyFeedbackRating_updated_at_idx" ON "AssemblyProcedureDocumentFeedbackRating"("updatedAt");

ALTER TABLE "AssemblyProcedureDocumentFeedbackCase" ADD CONSTRAINT "AssemblyFeedbackCase_proposal_fkey"
    FOREIGN KEY ("proposalId") REFERENCES "AssemblyProcedureDocumentFeedbackProposal"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssemblyProcedureDocumentFeedbackCase" ADD CONSTRAINT "AssemblyFeedbackCase_feedback_fkey"
    FOREIGN KEY ("feedbackId") REFERENCES "AssemblyProcedureDocumentFeedback"("id") ON DELETE CASCADE ON UPDATE CASCADE;
