BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

-- Changes to the schedule are visible after each existing write transaction, even
-- while its ingest run is PROCESSING. Queue only keys, and flush before each commit.
CREATE TABLE IF NOT EXISTS "PlanningBoardLaneChange" (
    "id" BIGSERIAL PRIMARY KEY,
    "transactionId" BIGINT NOT NULL,
    "flush" BOOLEAN NOT NULL,
    "changes" JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS "PlanningBoardLaneChange_transactionId_idx" ON "PlanningBoardLaneChange" ("transactionId");

CREATE OR REPLACE FUNCTION queue_planning_board_lane_changes(changes jsonb)
RETURNS void LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    queued text := nullif(current_setting('planning_board.lane_changes', true), '');
    merged jsonb;
BEGIN
    IF changes IS NULL OR queued = 'all' THEN
        RETURN;
    END IF;

    IF jsonb_array_length(changes) > 20 OR changes @> '[{"all_lanes":true}]' THEN
        merged := NULL;
    ELSIF queued IS NULL THEN
        merged := changes;
    ELSE
        SELECT jsonb_agg(DISTINCT change) INTO merged
        FROM jsonb_array_elements(queued::jsonb || changes) AS batch(change);
    END IF;

    -- The first change arms the deferred trigger; the bounded key set lives in
    -- transaction-local state, which also follows savepoint rollback.
    PERFORM set_config('planning_board.lane_changes',
        CASE WHEN jsonb_array_length(merged) <= 20 THEN merged::text ELSE 'all' END, true);
    IF queued IS NULL THEN
        INSERT INTO "PlanningBoardLaneChange" ("transactionId", "flush", "changes")
        VALUES (txid_current(), true, '[]');
    END IF;
END;
$$;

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
        SELECT jsonb_agg(DISTINCT jsonb_build_object('key', planning_board_lane_csv_key(c.data), 'order_part', true))
        INTO changes
        FROM pairs p CROSS JOIN LATERAL (VALUES (p.old_dashboard, p.old_data), (p.new_dashboard, p.new_data)) c(board, data)
        WHERE c.board = dashboard;
    ELSIF TG_OP = 'INSERT' THEN
        SELECT jsonb_agg(DISTINCT jsonb_build_object('key', planning_board_lane_csv_key("rowData"), 'order_part', true))
        INTO changes FROM new_rows WHERE "csvDashboardId" = dashboard;
    ELSIF TG_OP = 'DELETE' THEN
        SELECT jsonb_agg(DISTINCT jsonb_build_object('key', planning_board_lane_csv_key("rowData"), 'order_part', true))
        INTO changes FROM old_rows WHERE "csvDashboardId" = dashboard;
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
        SELECT jsonb_agg(DISTINCT jsonb_build_object(
            'key', ARRAY[c."fseiban", c."fhincd", c."fsigencd", c."fkojun", c."productNo"],
            'piece_set_id', CASE WHEN TG_TABLE_NAME = 'ProductionScheduleSessakuPieceSet' THEN c."id" END))
        INTO changes
        FROM (SELECT o.* FROM old_rows o JOIN new_rows n USING ("id") WHERE o."productNo" IS DISTINCT FROM n."productNo"
              UNION ALL
              SELECT n.* FROM old_rows o JOIN new_rows n USING ("id") WHERE o."productNo" IS DISTINCT FROM n."productNo") c
        WHERE c."csvDashboardId" = dashboard;
        PERFORM queue_planning_board_lane_changes(changes);
        RETURN NULL;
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
            SELECT jsonb_agg(DISTINCT jsonb_build_object(
                'row_id', c.data->>'csvDashboardRowId',
                'seiban', c.data->>'fseiban',
                'site', c.data->>'siteKey',
                'location', c.data->>'location',
                'resource', c.data->>'loadResourceCdFromFkojunstResourceSwap',
                'order_part', $3 = 'completion'))
            FROM (%s) c
        $query$, changes_query)
        INTO changes USING ignored, dashboard, kind;
    END IF;

    PERFORM queue_planning_board_lane_changes(changes);
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION flush_planning_board_lane_changes()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public
SET jit = off
AS $$
DECLARE
    dashboard CONSTANT text := '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01';
    queued text := nullif(current_setting('planning_board.lane_changes', true), '');
BEGIN
    DELETE FROM "PlanningBoardLaneChange" WHERE "id" = NEW."id";
    PERFORM set_config('planning_board.lane_changes', '', true);

    IF queued IS NULL THEN
        RETURN NULL;
    END IF;

    -- Match A1's order. The preceding writes and queue work held no A2 gate.
    -- After waiting for the gate, resolve the actual lanes with a fresh snapshot
    -- at READ COMMITTED. All dependency probes below are ordinary MVCC reads.
    PERFORM 1
    FROM "ProductionScheduleGrindingPlanningBoardLaneVersion"
    WHERE "csvDashboardId" = dashboard AND "siteKey" = '' AND "resourceCd" = ''
    FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    IF queued = 'all' THEN
        UPDATE "ProductionScheduleGrindingPlanningBoardLaneVersion"
        SET version = version + 1, "updatedAt" = statement_timestamp()
        WHERE "csvDashboardId" = dashboard AND "siteKey" <> '';
        RETURN NULL;
    END IF;

    WITH scoped AS MATERIALIZED (
        SELECT c.*
        FROM jsonb_to_recordset(queued::jsonb) c(
            key text[], row_id text, hash text, seiban text, site text, location text,
            resource text, order_part boolean, piece_set_id text
        )
    ), referenced_rows AS MATERIALIZED (
        SELECT q.site, q.location, q.resource, q.order_part,
               planning_board_lane_csv_key(src."rowData") AS key
        FROM scoped q LEFT JOIN "CsvDashboardRow" src
          ON src."id" = q.row_id AND src."csvDashboardId" = dashboard
        WHERE q.row_id IS NOT NULL
    ), seeds AS MATERIALIZED (
        SELECT site, location, key, order_part, piece_set_id FROM scoped WHERE key IS NOT NULL
        UNION ALL
        SELECT site, location, key, order_part, NULL FROM referenced_rows WHERE key IS NOT NULL
        UNION ALL
        SELECT NULL, NULL, planning_board_lane_csv_key(src."rowData"), true, NULL
        FROM scoped q JOIN "CsvDashboardRow" src ON src."csvDashboardId" = dashboard AND src."dataHash" = q.hash
        UNION ALL
        SELECT NULL, NULL, planning_board_lane_csv_key(src."rowData"), false, NULL
        FROM scoped q JOIN "CsvDashboardRow" src ON src."csvDashboardId" = dashboard
          AND btrim(src."rowData"->>'FSEIBAN') = btrim(q.seiban)
        WHERE q.seiban IS NOT NULL
    ), orders AS (
        SELECT DISTINCT btrim(key[1]) AS seiban, btrim(key[2]) AS part, btrim(key[5]) AS product
        FROM seeds WHERE order_part AND key[1] <> ''
    ), parents AS MATERIALIZED (
        SELECT site, location, key, piece_set_id FROM seeds
        UNION
        -- Completion and presence also feed the progress counts shown on bars
        -- for other operations of the same part/order. This includes all winner
        -- candidates, including raw ProductNo variants in the same partition.
        SELECT NULL, NULL, planning_board_lane_csv_key(src."rowData"), NULL
        FROM orders o JOIN "CsvDashboardRow" src ON src."csvDashboardId" = dashboard
          AND btrim(src."rowData"->>'FSEIBAN') = o.seiban
          AND (btrim(src."rowData"->>'FHINCD') = o.part OR (o.part = '' AND src."rowData"->>'FHINCD' IS NULL))
          AND btrim(coalesce(src."rowData"->>'ProductNo', '')) = o.product
    ), piece_sets AS (
        SELECT k.site, k.location, k.key, s."id"
        FROM parents k JOIN "ProductionScheduleSessakuPieceSet" s ON s."csvDashboardId" = dashboard
          AND (s."fseiban", s."fhincd", s."fsigencd", s."fkojun", s."productNo") =
              (k.key[1], k.key[2], k.key[3], k.key[4], k.key[5])
        UNION
        -- Preserve the old parent key when carry-over has moved the set itself.
        SELECT site, location, key, piece_set_id FROM parents WHERE piece_set_id IS NOT NULL
    ), pieces AS MATERIALIZED (
        SELECT s.site, s.location, p."id"
        FROM piece_sets s JOIN "ProductionScheduleSessakuPiece" p ON p."pieceSetId" = s."id"
    ), items AS (
        SELECT site, location, planning_board_lane_row_item(key) AS item FROM parents
        UNION
        SELECT site, location, planning_board_lane_row_item(key[1:4]) FROM parents
        UNION
        SELECT site, location, 'piece:' || "id" FROM pieces
        UNION
        SELECT p.site, p.location, 'pieceops:' || p."id" || ':' || s."fromOpNo"
        FROM pieces p JOIN "ProductionScheduleSessakuPieceOpSplit" s ON s."pieceId" = p."id"
    ), targets AS MATERIALIZED (
        -- Referenced rows can be gone by the time their FK cascades fire.
        SELECT site, location, NULL::text AS resource FROM referenced_rows WHERE key IS NULL
        UNION
        SELECT site, location, planning_board_lane_resource_cd(resource) FROM scoped WHERE resource IS NOT NULL
        UNION
        SELECT site, location, planning_board_lane_resource_cd(key[3]) FROM parents
        UNION
        SELECT o."siteKey", NULL, planning_board_lane_resource_cd(o."overrideResourceCd")
        FROM items i JOIN "ProductionScheduleGrindingPlanningBoardOverride" o
          ON o."csvDashboardId" = dashboard AND o."itemKey" = i.item
          AND (i.site IS NULL OR o."siteKey" = i.site OR o."siteKey" = i.location)
        WHERE o."overrideResourceCd" IS NOT NULL
    ), locked AS MATERIALIZED (
        SELECT lane."csvDashboardId", lane."siteKey", lane."resourceCd"
        FROM "ProductionScheduleGrindingPlanningBoardLaneVersion" lane
        WHERE lane."csvDashboardId" = dashboard AND lane."siteKey" <> ''
          AND EXISTS (
              SELECT 1 FROM targets t
              WHERE (t.site IS NULL OR t.site = lane."siteKey" OR t.location = lane."siteKey")
                AND (t.resource IS NULL OR t.resource = lane."resourceCd")
          )
        ORDER BY lane."csvDashboardId", lane."siteKey", lane."resourceCd"
        FOR NO KEY UPDATE OF lane
    )
    UPDATE "ProductionScheduleGrindingPlanningBoardLaneVersion" lane
    SET version = lane.version + 1, "updatedAt" = statement_timestamp()
    FROM locked l
    WHERE (lane."csvDashboardId", lane."siteKey", lane."resourceCd") = (l."csvDashboardId", l."siteKey", l."resourceCd");

    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS planning_board_lane_flush ON "PlanningBoardLaneChange";
CREATE CONSTRAINT TRIGGER planning_board_lane_flush
AFTER INSERT ON "PlanningBoardLaneChange"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW."flush")
EXECUTE FUNCTION flush_planning_board_lane_changes();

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
