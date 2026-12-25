ALTER TABLE "CsvDashboardIngestRun" ADD COLUMN "scheduleDayCompletedAt" TIMESTAMP(3);

WITH eligible AS (
  SELECT id, "messageId", COALESCE("sourceReceivedAt", "startedAt") AS received,
         (COALESCE("sourceReceivedAt", "startedAt") + INTERVAL '9 hours')::date AS day
  FROM "CsvDashboardIngestRun"
  WHERE "csvDashboardId" = '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01'
    AND status = 'COMPLETED' AND "rowSeenRecordedAt" IS NOT NULL AND "messageId" IS NOT NULL
)
UPDATE "CsvDashboardIngestRun" SET "scheduleDayCompletedAt" = CURRENT_TIMESTAMP
WHERE id = (
  SELECT id FROM eligible WHERE day = (
    -- 12月17日から1日8通になり、朝の途中でも4通になる。
    SELECT day FROM eligible WHERE day < DATE '2026-12-17' GROUP BY day HAVING COUNT(DISTINCT "messageId") = 4 ORDER BY day DESC LIMIT 1
  ) ORDER BY received DESC, id DESC LIMIT 1
);
