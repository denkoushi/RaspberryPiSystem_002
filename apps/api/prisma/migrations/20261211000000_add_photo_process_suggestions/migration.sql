CREATE TABLE "PhotoProcessSuggestion" (
    "id" TEXT NOT NULL,
    "sha256" VARCHAR(64) NOT NULL,
    "shootingTarget" VARCHAR(200) NOT NULL,
    "badgeId" TEXT,
    "values" JSONB NOT NULL,
    "text" TEXT NOT NULL,
    "checks" JSONB NOT NULL,
    "generator" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PhotoProcessSuggestion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PhotoProcessSuggestion_sha256_shootingTarget_key" ON "PhotoProcessSuggestion"("sha256", "shootingTarget");
