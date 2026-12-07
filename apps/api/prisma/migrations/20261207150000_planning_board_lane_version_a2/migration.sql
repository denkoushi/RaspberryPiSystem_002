BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

-- The queue, the commit-time flush and the board-table triggers come from 20261207140000.

CREATE OR REPLACE FUNCTION queue_planning_board_csv_row_change()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    dashboard CONSTANT text := '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01';
    changes jsonb;
BEGIN
    IF current_setting('planning_board.lane_changes', true) = 'all' THEN
        RETURN NULL;
    END IF;

    -- On the ingest hot path, filter by dashboard and compare typed fields before
    -- extracting keys. Source-run metadata and audit-only refreshes cannot change
    -- the schedule winner (its tie-breakers are createdAt and id).
    IF TG_OP = 'UPDATE' THEN
        WITH pairs AS (
            SELECT o."csvDashboardId" AS old_dashboard, o."rowData" AS old_data,
                   n."csvDashboardId" AS new_dashboard, n."rowData" AS new_data
            FROM (SELECT * FROM old_rows WHERE "csvDashboardId" = dashboard) o
            FULL JOIN (SELECT * FROM new_rows WHERE "csvDashboardId" = dashboard) n USING ("id")
            WHERE (o."id", o."csvDashboardId", o."rowData", o."dataHash",
                   o."createdAt", o."supersededAt", o."supersededReason")
                  IS DISTINCT FROM
                  (n."id", n."csvDashboardId", n."rowData", n."dataHash",
                   n."createdAt", n."supersededAt", n."supersededReason")
        )
        SELECT jsonb_agg(jsonb_build_object('key', key, 'order_part', true))
        INTO changes
        FROM (
            SELECT DISTINCT planning_board_lane_csv_key(c.data) AS key
            FROM pairs p CROSS JOIN LATERAL (VALUES (p.old_dashboard, p.old_data), (p.new_dashboard, p.new_data)) c(board, data)
            WHERE c.board = dashboard LIMIT 21
        ) changed;
    ELSIF TG_OP = 'INSERT' THEN
        SELECT jsonb_agg(jsonb_build_object('key', key, 'order_part', true))
        INTO changes FROM (
            SELECT DISTINCT planning_board_lane_csv_key("rowData") AS key
            FROM new_rows WHERE "csvDashboardId" = dashboard LIMIT 21
        ) changed;
    ELSIF TG_OP = 'DELETE' THEN
        SELECT jsonb_agg(jsonb_build_object('key', key, 'order_part', true))
        INTO changes FROM (
            SELECT DISTINCT planning_board_lane_csv_key("rowData") AS key
            FROM old_rows WHERE "csvDashboardId" = dashboard LIMIT 21
        ) changed;
    ELSE
        changes := '[{"all_lanes":true}]';
    END IF;
    PERFORM queue_planning_board_lane_changes(changes);
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION queue_planning_board_row_seen_change()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    changes jsonb;
BEGIN
    IF current_setting('planning_board.lane_changes', true) = 'all' THEN
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        -- The presence cutoff is always midnight JST. Time changes within
        -- the same JST date cannot change membership in any cutoff.
        SELECT jsonb_agg(jsonb_build_object('hash', "dataHash"))
        INTO changes
        FROM (
            SELECT coalesce(o."dataHash", n."dataHash") AS "dataHash"
            FROM old_rows o FULL JOIN new_rows n USING ("dataHash")
            WHERE ((o."lastSeenAt" + interval '9 hours')::date)
                IS DISTINCT FROM ((n."lastSeenAt" + interval '9 hours')::date)
            LIMIT 21
        ) changed;
    ELSIF TG_OP = 'INSERT' THEN
        SELECT jsonb_agg(jsonb_build_object('hash', "dataHash")) INTO changes FROM (SELECT "dataHash" FROM new_rows LIMIT 21) changed;
    ELSIF TG_OP = 'DELETE' THEN
        SELECT jsonb_agg(jsonb_build_object('hash', "dataHash")) INTO changes FROM (SELECT "dataHash" FROM old_rows LIMIT 21) changed;
    ELSE
        changes := '[{"all_lanes":true}]';
    END IF;
    PERFORM queue_planning_board_lane_changes(changes);
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION queue_planning_board_shared_change()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    dashboard CONSTANT text := '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01';
    kind text := TG_ARGV[0];
    ignored text[] := ARRAY['id', 'createdAt', 'updatedAt', 'lastSeenAt'];
    old_query text;
    new_query text;
    changes_query text;
    changes jsonb;
BEGIN
    IF current_setting('planning_board.lane_changes', true) = 'all' THEN
        RETURN NULL;
    END IF;

    IF TG_OP = 'TRUNCATE' THEN
        PERFORM queue_planning_board_lane_changes('[{"all_lanes":true}]');
        RETURN NULL;
    END IF;

    IF kind = 'transfer' THEN
        -- A2 captures the carry-over's key change. Other piece writes and
        -- links to downstream operations belong to A3.
        SELECT jsonb_agg(jsonb_build_object('key', key, 'piece_set_id', piece_set_id))
        INTO changes
        FROM (
            SELECT DISTINCT ARRAY[c."fseiban", c."fhincd", c."fsigencd", c."fkojun", c."productNo"] AS key,
                CASE WHEN TG_TABLE_NAME = 'ProductionScheduleSessakuPieceSet' THEN c."id" END AS piece_set_id
            FROM (SELECT o.* FROM old_rows o JOIN new_rows n USING ("id") WHERE o."productNo" IS DISTINCT FROM n."productNo"
                  UNION ALL
                  SELECT n.* FROM old_rows o JOIN new_rows n USING ("id") WHERE o."productNo" IS DISTINCT FROM n."productNo") c
            WHERE c."csvDashboardId" = dashboard LIMIT 21
        ) changed;
        PERFORM queue_planning_board_lane_changes(changes);
        RETURN NULL;
    END IF;

    IF TG_TABLE_NAME = 'ProductionScheduleDScheduleMinutesKindMembership' THEN
        -- Re-importing the same membership only moves the run pointer; the board reads seiban and kind.
        ignored := ignored || ARRAY['lastSourceRunId', 'lastMeetingDate'];
    END IF;

    IF kind IN ('rank', 'due') THEN
        -- Here updatedAt decides the preferred rank or the winning manual due date.
        ignored := array_remove(ignored, 'updatedAt');
    END IF;

    IF kind = 'run' THEN
        -- Capture publication, changes to eligibility or the cutoff inputs, and
        -- pruning. Keep id so deleting one of two equivalent runs is also captured.
        old_query := 'SELECT jsonb_build_array("id", "messageId", "rowSeenRecordedAt", "sourceReceivedAt", "startedAt", "completedAt") AS data
                      FROM old_rows WHERE "csvDashboardId" = $2 AND status = ''COMPLETED''';
        new_query := 'SELECT jsonb_build_array("id", "messageId", "rowSeenRecordedAt", "sourceReceivedAt", "startedAt", "completedAt") AS data
                      FROM new_rows WHERE "csvDashboardId" = $2 AND status = ''COMPLETED''';
    ELSE
        old_query := 'SELECT to_jsonb(r) - $1 AS data FROM old_rows r WHERE "csvDashboardId" = $2';
        new_query := 'SELECT to_jsonb(r) - $1 AS data FROM new_rows r WHERE "csvDashboardId" = $2';
    END IF;

    CASE TG_OP
        WHEN 'INSERT' THEN changes_query := new_query;
        WHEN 'DELETE' THEN changes_query := old_query;
        WHEN 'UPDATE' THEN changes_query := format(
            '(%1$s EXCEPT ALL %2$s) UNION ALL (%2$s EXCEPT ALL %1$s)', old_query, new_query);
    END CASE;

    IF kind = 'run' THEN
        EXECUTE format('SELECT ''[{"all_lanes":true}]''::jsonb WHERE EXISTS (%s)', changes_query)
        INTO changes USING ignored, dashboard;
    ELSE
        EXECUTE format($query$
            SELECT jsonb_agg(to_jsonb(changed) || jsonb_build_object('order_part', $3 = 'completion'))
            FROM (
                SELECT DISTINCT c.data->>'csvDashboardRowId' AS row_id, c.data->>'fseiban' AS seiban,
                    c.data->>'siteKey' AS site, c.data->>'location' AS location,
                    c.data->>'loadResourceCdFromFkojunstResourceSwap' AS resource
                FROM (%s) c LIMIT 21
            ) changed
        $query$, changes_query)
        INTO changes USING ignored, dashboard, kind;
    END IF;

    PERFORM queue_planning_board_lane_changes(changes);
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION pg_temp.install_planning_board_lane_a2_triggers(source_table text, handler text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    event record;
BEGIN
    FOR event IN SELECT * FROM (VALUES
        ('INSERT', 'REFERENCING NEW TABLE AS new_rows'),
        ('UPDATE', 'REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows'),
        ('DELETE', 'REFERENCING OLD TABLE AS old_rows'),
        ('TRUNCATE', '')
    ) e(name, transition)
    WHERE handler NOT LIKE '%transfer%' OR e.name = 'UPDATE'
    LOOP
        EXECUTE format('CREATE OR REPLACE TRIGGER %I AFTER %s ON %I %s FOR EACH STATEMENT EXECUTE FUNCTION %s',
            'planning_board_lane_a2_' || lower(event.name), event.name, source_table, event.transition, handler);
    END LOOP;
END;
$$;
COMMIT;

-- The CSV and progress flush joins overrides by item key.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
CREATE INDEX IF NOT EXISTS "PSGrindingPlanningOverride_dashboard_item_idx"
    ON "ProductionScheduleGrindingPlanningBoardOverride" ("csvDashboardId", "itemKey");
COMMIT;

-- The flush finds a seiban's source rows with planning_board_lane_trim; without
-- this index a one-row completion or due-date save scans every schedule row.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '120s';
CREATE INDEX IF NOT EXISTS "CsvDashboardRow_dashboard_lane_trim_fseiban_idx"
    ON "CsvDashboardRow" ("csvDashboardId", planning_board_lane_trim("rowData"->>'FSEIBAN'));
COMMIT;

-- Commit each source table's DDL before waiting for another table.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a2_triggers('CsvDashboardRow', 'queue_planning_board_csv_row_change()');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a2_triggers('ProductionScheduleRowSeen', 'queue_planning_board_row_seen_change()');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a2_triggers('CsvDashboardIngestRun', 'queue_planning_board_shared_change(''run'')');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a2_triggers('ProductionScheduleProgress', 'queue_planning_board_shared_change(''completion'')');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a2_triggers('ProductionScheduleExternalCompletion', 'queue_planning_board_shared_change(''completion'')');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a2_triggers('ProductionScheduleOrderAssignment', 'queue_planning_board_shared_change(''rank'')');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a2_triggers('ProductionScheduleDScheduleMinutes', 'queue_planning_board_shared_change(''seiban'')');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a2_triggers('ProductionScheduleDScheduleMinutesKindMembership', 'queue_planning_board_shared_change(''seiban'')');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a2_triggers('ProductionScheduleOrderSupplement', 'queue_planning_board_shared_change(''row'')');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a2_triggers('ProductionScheduleRowNote', 'queue_planning_board_shared_change(''row'')');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a2_triggers('ProductionScheduleSeibanDueDate', 'queue_planning_board_shared_change(''due'')');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a2_triggers('ProductionScheduleSeibanProcessingDueDate', 'queue_planning_board_shared_change(''due'')');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a2_triggers('ProductionScheduleSessakuPieceSet', 'queue_planning_board_shared_change(''transfer'')');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a2_triggers('ProductionScheduleSessakuPieceHistory', 'queue_planning_board_shared_change(''transfer'')');
COMMIT;
