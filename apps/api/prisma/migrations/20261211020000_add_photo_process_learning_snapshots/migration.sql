CREATE TABLE "PhotoProcessLearningSnapshot" (
    "id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "corrections" JSONB NOT NULL,
    "candidates" JSONB NOT NULL,
    "adoption" JSONB,
    "documentEdits" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PhotoProcessLearningSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PhotoProcessLearningSnapshot_date_key" ON "PhotoProcessLearningSnapshot"("date");
