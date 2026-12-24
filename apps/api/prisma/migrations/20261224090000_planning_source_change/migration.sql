BEGIN;
-- Longer than deadlock_timeout (1s): only then does PostgreSQL cancel an autovacuum that holds the table.
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10min';

-- Empty fseiban means all. NULL previousSeenAt requires an unconditional reread.
CREATE TABLE "ProductionSchedulePlanningSourceChange" (
    xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
    source text NOT NULL,
    fseiban text NOT NULL,
    "previousSeenAt" timestamp(3),
    "recordedAt" timestamptz(3) NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY (xid, source, fseiban)
);

CREATE TABLE "ProductionSchedulePlanningSourceCleanup" (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    "deletedThrough" xid8 NOT NULL
);

CREATE FUNCTION record_planning_source_change() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
DECLARE
    dashboard text := '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01';
    projection text;
    changed text;
    candidates text;
    comparison text := 'o.* IS DISTINCT FROM n.*';
BEGIN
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

-- Exclusions:
-- ProductionScheduleOrderAssignment, ProductionScheduleGlobalRowRank: not read by the board source.
-- ProductionScheduleDScheduleMinutesKindMembership: import only, result is in DScheduleMinutes.
-- ProductionScheduleFkojunstStatus: generation changes already require a full read.
DO $$
DECLARE
    src record;
    event record;
    attempts int := 0;
BEGIN
    -- A failed migration blocks every later release, and an automatic split or import can hold these
    -- tables for seconds. Take all locks together, or release them all and let the writers through.
    LOOP
        BEGIN
            LOCK TABLE "CsvDashboardRow", "ProductionScheduleSeibanDueDate", "ProductionScheduleSeibanProcessingDueDate",
                "ProductionScheduleDScheduleMinutes", "ProductionScheduleSeibanMachineNameSupplement",
                "ProductionScheduleProgress", "ProductionScheduleExternalCompletion", "ProductionScheduleRowNote",
                "ProductionScheduleOrderSupplement", "ProductionScheduleFkojunstMailStatus", "ProductionScheduleRowSeen",
                "ProductionSchedulePartProcessingType" IN SHARE ROW EXCLUSIVE MODE;
            EXIT;
        EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
            attempts := attempts + 1;
            IF attempts >= 150 THEN RAISE; END IF;
            PERFORM pg_sleep(1);
        END;
    END LOOP;
    FOR src IN SELECT * FROM (VALUES
        ('CsvDashboardRow', 'csv', 'id'),
        ('ProductionScheduleSeibanDueDate', 'direct', 'id'),
        ('ProductionScheduleSeibanProcessingDueDate', 'direct', 'id'),
        ('ProductionScheduleDScheduleMinutes', 'direct', 'id'),
        ('ProductionScheduleSeibanMachineNameSupplement', 'machine', 'id'),
        ('ProductionScheduleProgress', 'row', 'csvDashboardRowId'),
        ('ProductionScheduleExternalCompletion', 'row', 'csvDashboardRowId'),
        ('ProductionScheduleRowNote', 'row', 'id'),
        ('ProductionScheduleOrderSupplement', 'row', 'id'),
        ('ProductionScheduleFkojunstMailStatus', 'row', 'id'),
        ('ProductionScheduleRowSeen', 'seen', 'dataHash'),
        ('ProductionSchedulePartProcessingType', 'all', 'id')
    ) AS sources(tbl, kind, pk) LOOP
        FOR event IN SELECT * FROM (VALUES
            ('INSERT', 'REFERENCING NEW TABLE AS affected'),
            ('DELETE', 'REFERENCING OLD TABLE AS affected'),
            ('UPDATE', 'REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows'),
            ('TRUNCATE', '')
        ) AS events(op, refs) LOOP
            EXECUTE format('CREATE TRIGGER %I AFTER %s ON %I %s FOR EACH STATEMENT
                EXECUTE FUNCTION record_planning_source_change(%L, %L)',
                'planning_source_' || lower(event.op), event.op, src.tbl, event.refs, src.kind, src.pk);
        END LOOP;
    END LOOP;
END;
$$;
COMMIT;
