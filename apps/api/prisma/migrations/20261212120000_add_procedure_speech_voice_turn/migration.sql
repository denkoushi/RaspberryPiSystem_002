-- 研削の声の質問の記録。直前の質問の言い直し(同音語の聞き違い)かどうかを残す。
CREATE TABLE "ProcedureSpeechVoiceTurn" (
    "id" TEXT NOT NULL,
    "consultationId" TEXT NOT NULL,
    "questionText" TEXT NOT NULL,
    "alternatives" JSONB,
    "previousTurnId" TEXT,
    "gapMs" INTEGER,
    "similarity" DOUBLE PRECISION,
    "homophoneRephrase" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcedureSpeechVoiceTurn_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ProcedureSpeechVoiceTurn_consultationId_createdAt_idx" ON "ProcedureSpeechVoiceTurn"("consultationId", "createdAt");

ALTER TABLE "ProcedureSpeechVoiceTurn" ADD CONSTRAINT "ProcedureSpeechVoiceTurn_consultationId_fkey" FOREIGN KEY ("consultationId") REFERENCES "BusinessHermesConsultation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
