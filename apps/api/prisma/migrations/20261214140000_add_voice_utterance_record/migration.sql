CREATE TABLE "VoiceUtteranceRecord" (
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

    CONSTRAINT "VoiceUtteranceRecord_pkey" PRIMARY KEY ("utteranceId")
);
