ALTER TABLE "PhotoProcessProcedureDraft" ADD COLUMN "shootingTarget" VARCHAR(200);

-- Drafts made before the split keep opening: a draft whose steps all share one
-- shooting target takes that target (the newest one per part and target).
-- Drafts that mix targets stay NULL as whole-part drafts.
WITH targets AS (
  SELECT d."id", d."partNumber", d."createdAt",
         MIN(step->>'shootingTarget') AS "target",
         COUNT(DISTINCT step->>'shootingTarget') AS "count"
  FROM "PhotoProcessProcedureDraft" d
  CROSS JOIN LATERAL jsonb_array_elements(d."steps") AS step
  GROUP BY d."id", d."partNumber", d."createdAt"
), newest AS (
  SELECT "id", "target",
         ROW_NUMBER() OVER (PARTITION BY "partNumber", "target" ORDER BY "createdAt" DESC, "id" ASC) AS "rank"
  FROM targets
  WHERE "count" = 1 AND "target" IS NOT NULL
)
UPDATE "PhotoProcessProcedureDraft" d
SET "shootingTarget" = newest."target"
FROM newest
WHERE d."id" = newest."id" AND newest."rank" = 1;

CREATE UNIQUE INDEX "PhotoProcessProcedureDraft_partNumber_shootingTarget_key"
ON "PhotoProcessProcedureDraft"("partNumber", "shootingTarget");
