BEGIN;
-- Longer than deadlock_timeout (1s): only then does PostgreSQL cancel an autovacuum that holds the table.
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10min';

CREATE OR REPLACE FUNCTION record_planning_source_change() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
DECLARE
    dashboard text := '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01';
    projection text;
    changed text;
    candidates text;
    comparison text := 'o.* IS DISTINCT FROM n.*';
BEGIN
    IF TG_ARGV[0] = 'run' THEN
        INSERT INTO "ProductionSchedulePlanningSourceChange" (source, fseiban) VALUES ('FkojunstStatusMail', '') ON CONFLICT DO NOTHING;
        RETURN NULL;
    ELSIF TG_ARGV[0] = 'purchase' AND TG_OP <> 'TRUNCATE' THEN
        INSERT INTO "ProductionSchedulePlanningSourceChange" (source, fseiban)
        SELECT TG_TABLE_NAME, '' WHERE EXISTS (SELECT FROM affected) ON CONFLICT DO NOTHING;
        RETURN NULL;
    ELSIF TG_ARGV[0] = 'csv' THEN
        IF TG_OP = 'TRUNCATE' THEN
            changed := 'yes';
        ELSIF TG_OP = 'UPDATE' THEN
            -- Other dashboards rewrite thousands of rows at a time, so look for a mail row before joining both sides.
            -- Kept apart from the TG_OP test: one expression is planned as a whole, and an insert has no new_rows.
            IF EXISTS (SELECT FROM new_rows WHERE "csvDashboardId" = 'b7c8d9e0-f1a2-4b3c-9d4e-5f6a7b8c9d0e')
                OR EXISTS (SELECT FROM old_rows WHERE "csvDashboardId" = 'b7c8d9e0-f1a2-4b3c-9d4e-5f6a7b8c9d0e') THEN
                SELECT 'yes' INTO changed FROM old_rows o FULL JOIN new_rows n USING (id)
                WHERE 'b7c8d9e0-f1a2-4b3c-9d4e-5f6a7b8c9d0e' IN (o."csvDashboardId", n."csvDashboardId")
                  AND (o."rowData", o."csvDashboardId", o."sourceIngestRunId", o."sourceIngestRunStartedAt", o."sourceRowOrdinal", o."occurredAt", o."createdAt", o."updatedAt")
                  IS DISTINCT FROM (n."rowData", n."csvDashboardId", n."sourceIngestRunId", n."sourceIngestRunStartedAt", n."sourceRowOrdinal", n."occurredAt", n."createdAt", n."updatedAt") LIMIT 1;
            END IF;
        ELSE
            SELECT 'yes' INTO changed FROM affected WHERE "csvDashboardId" = 'b7c8d9e0-f1a2-4b3c-9d4e-5f6a7b8c9d0e' LIMIT 1;
        END IF;
        IF changed IS NOT NULL THEN
            INSERT INTO "ProductionSchedulePlanningSourceChange" (source, fseiban) VALUES ('FkojunstStatusMail', '') ON CONFLICT DO NOTHING;
        END IF;
    END IF;
    IF TG_OP = 'TRUNCATE' THEN
        INSERT INTO "ProductionSchedulePlanningSourceChange" (source, fseiban)
        VALUES (TG_TABLE_NAME, '') ON CONFLICT DO NOTHING;
        RETURN NULL;
    END IF;

    IF TG_ARGV[0] = 'seen' THEN
        -- Missing, deleted or backwards-moving presence cannot be skipped by a cutoff.
        IF TG_OP = 'UPDATE' THEN
            changed := $sql$
                SELECT COALESCE(n."dataHash", o."dataHash") AS key,
                       CASE WHEN n."lastSeenAt" > o."lastSeenAt" THEN o."lastSeenAt" END AS previous
                FROM old_rows o FULL JOIN new_rows n USING ("dataHash")
                WHERE (o."lastSeenAt" + interval '9 hours')::date
                      IS DISTINCT FROM (n."lastSeenAt" + interval '9 hours')::date
            $sql$;
        ELSE
            changed := 'SELECT "dataHash" AS key, NULL::timestamp AS previous FROM affected';
        END IF;
        candidates := $sql$
            SELECT btrim(r."rowData"->>'FSEIBAN') AS seiban, c.previous
            FROM changed c JOIN "CsvDashboardRow" r ON r."dataHash" = c.key
            WHERE r."csvDashboardId" = $1
        $sql$;
    ELSE
        -- Project both sides before filtering so dashboard/key moves invalidate both.
        CASE TG_ARGV[0]
            WHEN 'csv' THEN projection := '%1$s."csvDashboardId", %1$s."rowData"->>''FSEIBAN''';
            WHEN 'machine' THEN
                projection := '%1$s."sourceCsvDashboardId", %1$s.fseiban';
                dashboard := 'e2f3a4b5-c6d7-4e8f-9a0b-1c2d3e4f5a6b';
            WHEN 'direct' THEN projection := '%1$s."csvDashboardId", %1$s.fseiban';
            WHEN 'all' THEN projection := '%1$s."csvDashboardId", ''''::text';
            WHEN 'row' THEN projection := '%1$s."csvDashboardId", %1$s."csvDashboardRowId"';
        END CASE;
        IF TG_OP = 'UPDATE' THEN
            -- A supplement refresh touches lastSeenAt even when no board field changes.
            IF TG_TABLE_NAME = 'ProductionScheduleOrderSupplement' THEN
                comparison := '(o."csvDashboardId", o."csvDashboardRowId", o."productNo", o."plannedQuantity", o."plannedEndDate", o."updatedAt")
                    IS DISTINCT FROM (n."csvDashboardId", n."csvDashboardRowId", n."productNo", n."plannedQuantity", n."plannedEndDate", n."updatedAt")';
            END IF;
            changed := format('SELECT v.key FROM old_rows o FULL JOIN new_rows n USING (%I)
                CROSS JOIN LATERAL (VALUES (%s), (%s)) v(dashboard, key)
                WHERE v.dashboard = $1 AND (%s)', TG_ARGV[1],
                format(projection, 'o'), format(projection, 'n'), comparison);
        ELSE
            changed := format('SELECT v.key FROM affected a
                CROSS JOIN LATERAL (VALUES (%s)) v(dashboard, key)
                WHERE v.dashboard = $1', format(projection, 'a'));
        END IF;
        IF TG_ARGV[0] = 'row' THEN
            candidates := $sql$
                SELECT btrim(r."rowData"->>'FSEIBAN') AS seiban, NULL::timestamp AS previous
                FROM (SELECT DISTINCT key FROM changed) c JOIN "CsvDashboardRow" r ON r.id = c.key
                WHERE r."csvDashboardId" = $1
            $sql$;
        ELSE
            candidates := 'SELECT btrim(key) AS seiban, NULL::timestamp AS previous FROM changed';
        END IF;
    END IF;

    EXECUTE format($sql$
        WITH changed AS (%s), candidates AS (%s)
        INSERT INTO "ProductionSchedulePlanningSourceChange" AS log (source, fseiban, "previousSeenAt")
        SELECT $2, seiban, CASE WHEN bool_and(previous IS NOT NULL) THEN min(previous) END
        FROM candidates WHERE seiban <> '' OR $3
        GROUP BY seiban
        ON CONFLICT (xid, source, fseiban) DO UPDATE
        SET "previousSeenAt" = excluded."previousSeenAt"
        WHERE log."previousSeenAt" IS NOT NULL AND
              (excluded."previousSeenAt" IS NULL OR excluded."previousSeenAt" < log."previousSeenAt")
    $sql$, changed, candidates) USING dashboard, TG_TABLE_NAME::text, TG_ARGV[0] = 'all';
    RETURN NULL;
END;
$$;

DO $$
DECLARE attempts int := 0;
BEGIN
    LOOP
        BEGIN
            LOCK TABLE "PurchaseOrderLookupRow", "CsvDashboardIngestRun" IN SHARE ROW EXCLUSIVE MODE;
            EXIT;
        EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
            attempts := attempts + 1;
            IF attempts >= 150 THEN RAISE; END IF;
            PERFORM pg_sleep(1);
        END;
    END LOOP;
END;
$$;
CREATE TRIGGER planning_purchase_insert AFTER INSERT ON "PurchaseOrderLookupRow" REFERENCING NEW TABLE AS affected
    FOR EACH STATEMENT EXECUTE FUNCTION record_planning_source_change('purchase');
CREATE TRIGGER planning_purchase_update AFTER UPDATE ON "PurchaseOrderLookupRow" REFERENCING NEW TABLE AS affected
    FOR EACH STATEMENT EXECUTE FUNCTION record_planning_source_change('purchase');
CREATE TRIGGER planning_purchase_delete AFTER DELETE ON "PurchaseOrderLookupRow" REFERENCING OLD TABLE AS affected
    FOR EACH STATEMENT EXECUTE FUNCTION record_planning_source_change('purchase');
CREATE TRIGGER planning_purchase_truncate AFTER TRUNCATE ON "PurchaseOrderLookupRow"
    FOR EACH STATEMENT EXECUTE FUNCTION record_planning_source_change('purchase');
CREATE TRIGGER planning_mail_update AFTER UPDATE ON "CsvDashboardIngestRun" FOR EACH ROW
    WHEN ('b7c8d9e0-f1a2-4b3c-9d4e-5f6a7b8c9d0e' IN (OLD."csvDashboardId", NEW."csvDashboardId")
      AND (OLD.status IS DISTINCT FROM NEW.status OR OLD."completedAt" IS DISTINCT FROM NEW."completedAt"))
    EXECUTE FUNCTION record_planning_source_change('run');
CREATE TRIGGER planning_mail_delete AFTER DELETE ON "CsvDashboardIngestRun" FOR EACH ROW
    WHEN (OLD."csvDashboardId" = 'b7c8d9e0-f1a2-4b3c-9d4e-5f6a7b8c9d0e') EXECUTE FUNCTION record_planning_source_change('run');
COMMIT;
