BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

-- One row arms the deferred trigger. Its payload stays in transaction-local settings.
CREATE TABLE IF NOT EXISTS "PlanningBoardLaneChange" (
    "id" BIGSERIAL PRIMARY KEY,
    "flush" BOOLEAN NOT NULL
);

CREATE OR REPLACE FUNCTION queue_planning_board_lane_changes(changes jsonb)
RETURNS void LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    queued text := nullif(current_setting('planning_board.lane_changes', true), '');
    lane_targets text := nullif(current_setting('planning_board.lane_targets', true), '');
    merged jsonb;
BEGIN
    IF changes IS NULL OR lane_targets = 'all' THEN
        RETURN;
    END IF;

    IF jsonb_typeof(changes) = 'object' THEN
        -- Board entries contain resolved lanes and item keys. Keep their dashboard and site scopes
        -- even if the shared-source queue has fallen back to all production lanes.
        IF changes @> '{"all_lanes":true}' THEN
            PERFORM set_config('planning_board.lane_targets', 'all', true);
        ELSE
            SELECT jsonb_agg(target) INTO merged
            FROM (
                SELECT DISTINCT target
                FROM jsonb_array_elements(coalesce(lane_targets::jsonb, '[]') || (changes->'lanes')) batch(target)
                LIMIT 21
            ) targets;
            PERFORM set_config('planning_board.lane_targets',
                CASE WHEN jsonb_array_length(merged) <= 20 THEN merged::text ELSE 'all' END, true);
        END IF;
    ELSIF queued IS DISTINCT FROM 'all' THEN
        IF jsonb_array_length(changes) <= 20 AND NOT changes @> '[{"all_lanes":true}]' THEN
            SELECT jsonb_agg(DISTINCT change) INTO merged
            FROM jsonb_array_elements(coalesce(queued::jsonb, '[]') || changes) batch(change);
        END IF;
        PERFORM set_config('planning_board.lane_changes',
            CASE WHEN jsonb_array_length(merged) <= 20 THEN merged::text ELSE 'all' END, true);
    END IF;

    IF queued IS NULL AND lane_targets IS NULL THEN
        INSERT INTO "PlanningBoardLaneChange" ("flush") VALUES (true);
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION resolve_planning_board_lane_item(
    target_dashboard text, target_site text, target_item text, parent_item text, original text, kind text
)
RETURNS TABLE(site text, resource text) LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
    WITH sites AS (
        SELECT target_site AS site WHERE target_site IS NOT NULL
        UNION ALL
        SELECT DISTINCT v."siteKey" FROM "ProductionScheduleGrindingPlanningBoardLaneVersion" v
        WHERE target_site IS NULL AND v."csvDashboardId" = target_dashboard AND v."resourceCd" <> ''
    )
    SELECT s.site, planning_board_lane_resource_cd(r.resource)
    FROM sites s
    LEFT JOIN "ProductionScheduleGrindingPlanningBoardOverride" own
      ON (own."csvDashboardId", own."siteKey", own."itemKey") = (target_dashboard, s.site, target_item)
    LEFT JOIN "ProductionScheduleGrindingPlanningBoardOverride" parent
      ON (parent."csvDashboardId", parent."siteKey", parent."itemKey") = (target_dashboard, s.site, parent_item)
    CROSS JOIN LATERAL (VALUES
        (CASE WHEN own."itemKey" IS NOT NULL THEN coalesce(own."overrideResourceCd", original)
              ELSE coalesce(parent."overrideResourceCd", original) END, true),
        (original, kind IN ('Override', 'DueScope'))
    ) r(resource, is_target)
    WHERE r.is_target;
$$;

CREATE OR REPLACE FUNCTION bump_planning_board_lane_versions()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    kind text := coalesce(TG_ARGV[0], 'Truncate');
    ignored text[] := ARRAY['createdAt', 'updatedAt', 'version'];
    old_query text := 'SELECT to_jsonb(r) - $1 AS data FROM old_rows r';
    new_query text := 'SELECT to_jsonb(r) - $1 AS data FROM new_rows r';
    changes_query text;
    changes jsonb;
BEGIN
    IF TG_OP = 'TRUNCATE' THEN
        -- No transition rows exist. All dashboards may have used this table.
        PERFORM queue_planning_board_lane_changes('{"all_lanes":true}');
        RETURN NULL;
    END IF;

    -- TestBar.id is the identity of the displayed bar. The other surrogate ids are bookkeeping.
    IF kind <> 'TestBar' THEN
        ignored := array_append(ignored, 'id');
    END IF;

    IF TG_OP = 'INSERT' THEN
        changes_query := format('SELECT data, false AS is_before FROM (%s) n', new_query);
    ELSIF TG_OP = 'DELETE' THEN
        changes_query := format('SELECT data, true AS is_before FROM (%s) o', old_query);
    ELSIF TG_OP = 'UPDATE' THEN
        changes_query := format(
            'SELECT data, true AS is_before FROM (%1$s EXCEPT %2$s) o
             UNION ALL SELECT data, false AS is_before FROM (%2$s EXCEPT %1$s) n', old_query, new_query);
    END IF;

    -- Keep both sides of changed rows, projecting only the columns used for lane resolution.
    EXECUTE format($query$
        SELECT jsonb_agg(DISTINCT jsonb_build_object(
            'dashboard', coalesce(c.data->>'csvDashboardId', (
                SELECT src."csvDashboardId" FROM "CsvDashboardRow" src WHERE src."id" = c.data->>'sourceRowId'
            )),
            'site', CASE WHEN $2 IN ('Mount', 'CompletionBlink') THEN NULL ELSE c.data->>'siteKey' END,
            'source_row', c.data->>'sourceRowId',
            'item', c.data->>'itemKey',
            'seiban', c.data->>'fseiban',
            'resource', coalesce(c.data->>'resourceCd', c.data->>'overrideResourceCd'),
            'is_before', c.is_before))
        FROM (%s) c
    $query$, changes_query) INTO changes USING ignored, kind;

    IF changes IS NULL THEN
        RETURN NULL;
    END IF;

    -- Resolve OLD and NEW against the statement snapshot, before rows can move or disappear.
    WITH RECURSIVE requests AS (
        SELECT ord AS request_id, c.*,
            coalesce(substring(c.item FROM '^piece:([^:]+)$'),
                     substring(c.item FROM '^pieceops:([^:]+):[1-9][0-9]*$')) AS piece_id,
            substring(c.item FROM '^pieceops:[^:]+:([1-9][0-9]*)$') AS range_no
        FROM ROWS FROM (jsonb_to_recordset(changes)
            AS (dashboard text, site text, source_row text, item text, seiban text, resource text, is_before boolean))
            WITH ORDINALITY AS c(dashboard, site, source_row, item, seiban, resource, is_before, ord)
    ), request_keys AS MATERIALIZED (
        SELECT q.*,
            CASE WHEN s."id" IS NOT NULL THEN ARRAY[s."fseiban", s."fhincd", s."fsigencd", s."fkojun", s."productNo"]
                 ELSE planning_board_lane_decode_row_key(q.item) END AS logical_key
        FROM requests q
        LEFT JOIN "ProductionScheduleSessakuPiece" p ON p."id" = q.piece_id
          AND (q.range_no IS NULL OR TG_OP = 'DELETE' OR EXISTS (
              SELECT 1 FROM "ProductionScheduleSessakuPieceOpSplit" split
              WHERE split."pieceId" = p."id" AND split."fromOpNo"::text = q.range_no
          ))
        LEFT JOIN "ProductionScheduleSessakuPieceSet" s
          ON s."id" = p."pieceSetId" AND s."csvDashboardId" = q.dashboard
        WHERE kind NOT IN ('State', 'TestBar') AND q.dashboard IS NOT NULL
    ), parents AS (
        -- Keep the probes parameterized even when the transition table has many requests.
        SELECT q.request_id, src.logical_key
        FROM request_keys q
        CROSS JOIN LATERAL (
            SELECT planning_board_lane_csv_key(src."rowData") AS logical_key
            FROM "CsvDashboardRow" src
            WHERE src."id" = q.source_row AND src."csvDashboardId" = q.dashboard
            OFFSET 0
        ) src
        WHERE src.logical_key[1:cardinality(q.logical_key)] = q.logical_key
        UNION ALL
        -- Match the winner lookup index's expressions, including NULLs encoded as empty strings.
        -- Include all raw candidates for legacy 4-element keys.
        SELECT q.request_id, planning_board_lane_csv_key(src."rowData")
        FROM request_keys q
        CROSS JOIN LATERAL (
            SELECT src."rowData"
            FROM "CsvDashboardRow" src
            WHERE src."csvDashboardId" = q.dashboard
              AND coalesce(src."rowData"->>'FSEIBAN', '') = q.logical_key[1]
              AND coalesce(src."rowData"->>'FHINCD', '') = q.logical_key[2]
              AND coalesce(src."rowData"->>'FSIGENCD', '') = q.logical_key[3]
              AND coalesce(src."rowData"->>'FKOJUN', '') = q.logical_key[4]
            OFFSET 0
        ) src
        WHERE q.source_row IS NULL AND q.seiban IS NULL
          AND CASE WHEN cardinality(q.logical_key) = 5
              THEN coalesce(src."rowData"->>'ProductNo', '') = q.logical_key[5]
              ELSE true END
        UNION ALL
        SELECT q.request_id, planning_board_lane_csv_key(src."rowData")
        FROM request_keys q
        CROSS JOIN LATERAL (
            SELECT src."rowData"
            FROM "CsvDashboardRow" src
            WHERE src."csvDashboardId" = q.dashboard
              AND btrim(src."rowData"->>'FSEIBAN') = btrim(q.seiban)
              AND src."rowData"->>'FSEIBAN' = q.seiban
            OFFSET 0
        ) src
        WHERE q.source_row IS NULL AND q.seiban IS NOT NULL
    ), related_sets AS (
        SELECT q.request_id, s."id", p.logical_key
        FROM parents p JOIN requests q USING (request_id)
        JOIN "ProductionScheduleSessakuPieceSet" s ON s."csvDashboardId" = q.dashboard
          AND (s."fseiban", s."fhincd", s."fsigencd", s."fkojun", s."productNo") =
              (p.logical_key[1], p.logical_key[2], p.logical_key[3], p.logical_key[4], p.logical_key[5])
        UNION
        SELECT f.request_id, s."id", ARRAY[s."fseiban", s."fhincd", s."fsigencd", s."fkojun", s."productNo"]
        FROM related_sets f JOIN requests q USING (request_id)
        JOIN "ProductionScheduleSessakuPieceSet" s ON s."sourcePieceSetId" = f."id" AND s."csvDashboardId" = q.dashboard
        WHERE q.piece_id IS NULL
    ), pieces AS (
        SELECT q.request_id, p."id", s.logical_key
        FROM related_sets s JOIN requests q USING (request_id)
        JOIN "ProductionScheduleSessakuPiece" p ON p."pieceSetId" = s."id"
          AND (q.piece_id IS NULL OR p."id" = q.piece_id)
        UNION
        SELECT f.request_id, p."id", ARRAY[s."fseiban", s."fhincd", s."fsigencd", s."fkojun", s."productNo"]
        FROM pieces f JOIN requests q USING (request_id)
        JOIN "ProductionScheduleSessakuPiece" p ON p."sourcePieceId" = f."id"
        JOIN "ProductionScheduleSessakuPieceSet" s ON s."id" = p."pieceSetId" AND s."csvDashboardId" = q.dashboard
    ), items AS (
        SELECT p.request_id, planning_board_lane_row_item(p.logical_key) AS parent_item,
            planning_board_lane_row_item(p.logical_key) AS item, p.logical_key[3] AS original
        FROM parents p JOIN requests q USING (request_id) WHERE q.piece_id IS NULL
        UNION
        SELECT p.request_id, planning_board_lane_row_item(p.logical_key),
            'piece:' || p."id", p.logical_key[3]
        FROM pieces p JOIN requests q USING (request_id)
        WHERE q.range_no IS NULL OR p."id" <> q.piece_id
        UNION
        SELECT p.request_id, planning_board_lane_row_item(p.logical_key),
            'pieceops:' || p."id" || ':' || split."fromOpNo", p.logical_key[3]
        FROM pieces p JOIN requests q USING (request_id)
        JOIN "ProductionScheduleSessakuPieceOpSplit" split ON split."pieceId" = p."id"
          AND (q.range_no IS NULL OR p."id" <> q.piece_id OR split."fromOpNo"::text = q.range_no)
        UNION
        -- A merge removes OpSplit before it removes the old range's board records.
        SELECT p.request_id, planning_board_lane_row_item(p.logical_key), q.item, p.logical_key[3]
        FROM pieces p JOIN requests q USING (request_id)
        WHERE TG_OP = 'DELETE' AND q.range_no IS NOT NULL AND p."id" = q.piece_id
    ), item_keys AS MATERIALIZED (
        SELECT DISTINCT q.dashboard, q.site, i.item, i.parent_item, i.original, kind AS kind
        FROM items i JOIN requests q USING (request_id)
        LIMIT 21
    ), targets AS (
        SELECT q.dashboard, q.site, NULL::text AS resource
        FROM requests q
        WHERE kind = 'State' OR (
          kind <> 'TestBar' AND NOT EXISTS (SELECT 1 FROM parents p WHERE p.request_id = q.request_id)
        )
        UNION
        SELECT q.dashboard, q.site, planning_board_lane_resource_cd(q.resource)
        FROM requests q WHERE kind = 'TestBar' OR q.resource IS NOT NULL
        UNION
        SELECT i.dashboard, t.site, t.resource
        FROM item_keys i
        CROSS JOIN LATERAL resolve_planning_board_lane_item(i.dashboard, i.site, i.item, i.parent_item, i.original, i.kind) t
        UNION
        -- An inserted piece override replaces the entire parent override, even with a NULL resource.
        SELECT q.dashboard, q.site, planning_board_lane_resource_cd(parent."overrideResourceCd")
        FROM items i JOIN requests q USING (request_id)
        JOIN "ProductionScheduleGrindingPlanningBoardOverride" parent
          ON (parent."csvDashboardId", parent."siteKey", parent."itemKey") = (q.dashboard, q.site, i.parent_item)
        WHERE kind = 'Override' AND i.item = q.item AND i.item <> i.parent_item
          AND parent."overrideResourceCd" IS NOT NULL AND NOT q.is_before
          AND NOT EXISTS (
            SELECT 1 FROM requests previous
            WHERE previous.is_before AND (previous.dashboard, previous.site, previous.item) = (q.dashboard, q.site, q.item)
          )
    ), batch AS (
        SELECT to_jsonb(i) AS entry FROM item_keys i
        UNION ALL
        SELECT to_jsonb(t) FROM targets t
        LIMIT 21
    )
    SELECT jsonb_agg(entry) INTO changes FROM batch;

    IF changes IS NOT NULL THEN
        PERFORM queue_planning_board_lane_changes(jsonb_build_object('lanes', changes));
    END IF;
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION flush_planning_board_lane_changes()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public
SET jit = off
AS $$
DECLARE
    production_dashboard CONSTANT text := '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01';
    queued text := nullif(current_setting('planning_board.lane_changes', true), '');
    lane_targets text := nullif(current_setting('planning_board.lane_targets', true), '');
    board_targets jsonb := CASE WHEN lane_targets = 'all' THEN '[{"all_lanes":true}]'::jsonb ELSE lane_targets::jsonb END;
BEGIN
    DELETE FROM "PlanningBoardLaneChange" WHERE "id" = NEW."id";
    PERFORM set_config('planning_board.lane_changes', '', true);
    PERFORM set_config('planning_board.lane_targets', '', true);

    -- Lock registration gates in dashboard order before locking any lane rows.
    -- At READ COMMITTED the following dependency probes use a fresh snapshot.
    PERFORM 1
    FROM "ProductionScheduleGrindingPlanningBoardLaneVersion" gate
    WHERE gate."siteKey" = '' AND gate."resourceCd" = ''
      AND ((queued IS NOT NULL AND gate."csvDashboardId" = production_dashboard) OR EXISTS (
          SELECT 1 FROM jsonb_to_recordset(board_targets) t(dashboard text)
          WHERE t.dashboard IS NULL OR t.dashboard = gate."csvDashboardId"
      ))
    ORDER BY gate."csvDashboardId"
    FOR NO KEY UPDATE OF gate;

    WITH scoped AS MATERIALIZED (
        SELECT c.*
        FROM jsonb_to_recordset(nullif(queued, 'all')::jsonb) c(
            key text[], row_id text, hash text, seiban text, site text, location text,
            resource text, order_part boolean, piece_set_id text
        )
    ), referenced_rows AS MATERIALIZED (
        SELECT q.site, q.location, q.resource, q.order_part,
               planning_board_lane_csv_key(src."rowData") AS key
        FROM scoped q LEFT JOIN "CsvDashboardRow" src
          ON src."id" = q.row_id AND src."csvDashboardId" = production_dashboard
        WHERE q.row_id IS NOT NULL
    ), seeds AS MATERIALIZED (
        SELECT site, location, key, order_part, piece_set_id FROM scoped WHERE key IS NOT NULL
        UNION ALL
        SELECT site, location, key, order_part, NULL FROM referenced_rows WHERE key IS NOT NULL
        UNION ALL
        SELECT NULL, NULL, planning_board_lane_csv_key(src."rowData"), true, NULL
        FROM scoped q JOIN "CsvDashboardRow" src ON src."csvDashboardId" = production_dashboard AND src."dataHash" = q.hash
        UNION ALL
        SELECT NULL, NULL, planning_board_lane_csv_key(src."rowData"), false, NULL
        FROM scoped q JOIN "CsvDashboardRow" src ON src."csvDashboardId" = production_dashboard
          AND planning_board_lane_trim(src."rowData"->>'FSEIBAN') = planning_board_lane_trim(q.seiban)
        WHERE q.seiban IS NOT NULL
    ), orders AS (
        SELECT DISTINCT planning_board_lane_trim(key[1]) AS seiban, planning_board_lane_trim(key[2]) AS part, planning_board_lane_trim(key[5]) AS product
        FROM seeds WHERE order_part AND key[1] <> ''
    ), parents AS MATERIALIZED (
        SELECT site, location, key, piece_set_id FROM seeds
        UNION
        -- Completion and presence also feed the progress counts shown on bars
        -- for other operations of the same part/order. This includes all winner
        -- candidates, including raw ProductNo variants in the same partition.
        SELECT NULL, NULL, planning_board_lane_csv_key(src."rowData"), NULL
        FROM orders o JOIN "CsvDashboardRow" src ON src."csvDashboardId" = production_dashboard
          AND planning_board_lane_trim(src."rowData"->>'FSEIBAN') = o.seiban
          AND (planning_board_lane_trim(src."rowData"->>'FHINCD') = o.part OR (o.part = '' AND src."rowData"->>'FHINCD' IS NULL))
          AND planning_board_lane_trim(coalesce(src."rowData"->>'ProductNo', '')) = o.product
    ), missing_hours AS (
        -- The process uses its own resource but reads display and due inputs from a donor
        -- with the same manufacturing order number (ProductNo, stored as fsezono).
        SELECT p.site, p.location, m."fkoteicd" AS resource
        FROM parents p JOIN "ProductionScheduleMissingStandardHoursProcess" m
          ON m."csvDashboardId" = production_dashboard AND m."fsezono" = planning_board_lane_trim(p.key[5])
    ), load_swaps AS (
        -- Load swaps belong to CSV rows. Probe all raw rows for the affected logical key.
        SELECT p.site, p.location, ext."loadResourceCdFromFkojunstResourceSwap" AS resource
        FROM parents p
        CROSS JOIN LATERAL (
            SELECT src."id"
            FROM "CsvDashboardRow" src
            WHERE src."csvDashboardId" = production_dashboard
              AND coalesce(src."rowData"->>'FSEIBAN', '') = p.key[1]
              AND coalesce(src."rowData"->>'FHINCD', '') = p.key[2]
              AND coalesce(src."rowData"->>'FSIGENCD', '') = p.key[3]
              AND coalesce(src."rowData"->>'FKOJUN', '') = p.key[4]
              AND coalesce(src."rowData"->>'ProductNo', '') = p.key[5]
            OFFSET 0
        ) src
        JOIN "ProductionScheduleExternalCompletion" ext
          ON ext."csvDashboardRowId" = src."id" AND ext."csvDashboardId" = production_dashboard
        WHERE ext."loadResourceCdFromFkojunstResourceSwap" IS NOT NULL
    ), piece_sets AS (
        SELECT k.site, k.location, k.key, s."id"
        FROM parents k JOIN "ProductionScheduleSessakuPieceSet" s ON s."csvDashboardId" = production_dashboard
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
        SELECT site, location, planning_board_lane_resource_cd(resource) FROM missing_hours
        UNION
        SELECT site, location, planning_board_lane_resource_cd(resource) FROM load_swaps
        UNION
        SELECT o."siteKey", NULL, planning_board_lane_resource_cd(o."overrideResourceCd")
        FROM items i JOIN "ProductionScheduleGrindingPlanningBoardOverride" o
          ON o."csvDashboardId" = production_dashboard AND o."itemKey" = i.item
          AND (i.site IS NULL OR o."siteKey" = i.site OR o."siteKey" = i.location)
        WHERE o."overrideResourceCd" IS NOT NULL
    ), board_entries AS MATERIALIZED (
        SELECT * FROM jsonb_to_recordset(board_targets) t(
            dashboard text, site text, resource text, item text, parent_item text, original text, kind text
        )
    ), lane_targets_to_flush AS (
        SELECT production_dashboard AS dashboard, site, location, resource FROM targets
        UNION ALL
        SELECT production_dashboard, NULL, NULL, NULL WHERE queued = 'all'
        UNION ALL
        SELECT t.dashboard, t.site, NULL, t.resource FROM board_entries t WHERE t.kind IS NULL
        UNION ALL
        -- Re-read both per-site overrides and the set of registered sites after acquiring the gates.
        SELECT i.dashboard, t.site, NULL, t.resource
        FROM board_entries i
        CROSS JOIN LATERAL resolve_planning_board_lane_item(i.dashboard, i.site, i.item, i.parent_item, i.original, i.kind) t
        WHERE i.kind IS NOT NULL
    ), locked AS MATERIALIZED (
        SELECT lane."csvDashboardId", lane."siteKey", lane."resourceCd"
        FROM "ProductionScheduleGrindingPlanningBoardLaneVersion" lane
        WHERE lane."siteKey" <> '' AND EXISTS (
              SELECT 1 FROM lane_targets_to_flush t
              WHERE (t.dashboard IS NULL OR t.dashboard = lane."csvDashboardId")
                AND (t.site IS NULL OR t.site = lane."siteKey" OR t.location = lane."siteKey")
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

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgrelid = '"PlanningBoardLaneChange"'::regclass AND tgname = 'planning_board_lane_flush'
    ) THEN
        CREATE CONSTRAINT TRIGGER planning_board_lane_flush
        AFTER INSERT ON "PlanningBoardLaneChange"
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW WHEN (NEW."flush")
        EXECUTE FUNCTION flush_planning_board_lane_changes();
    END IF;
END;
$$;
COMMIT;
