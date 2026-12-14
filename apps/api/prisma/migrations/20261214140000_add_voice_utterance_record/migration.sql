CREATE TABLE "voice_utterance_records" (
    "utteranceId" TEXT NOT NULL,
    "consultationId" TEXT,
    "context" TEXT NOT NULL,
    "audioPath" TEXT,
    "audioBytes" INTEGER,
    "speechEnd" TEXT,
    "marks" JSONB,
    "transcript" TEXT,
    "referenceText" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "voice_utterance_records_pkey" PRIMARY KEY ("utteranceId")
);
