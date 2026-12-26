-- Stop resolving lanes once every lane is bound to be marked: large order saves wrote thousands of
-- Override rows and spent seconds resolving each one only to end as 'all'.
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
    many boolean;
BEGIN
    IF TG_OP = 'TRUNCATE' THEN
        -- No transition rows exist. All dashboards may have used this table.
        PERFORM queue_planning_board_lane_changes('{"all_lanes":true}');
        RETURN NULL;
    END IF;

    -- Once every lane is marked, the queue ignores later changes, so do not resolve them.
    IF nullif(current_setting('planning_board.lane_targets', true), '') = 'all' THEN
        RETURN NULL;
    END IF;

    -- TestBar.id is the identity of the displayed bar. The other surrogate ids are bookkeeping.
    IF kind <> 'TestBar' THEN
        ignored := array_append(ignored, 'id');
    END IF;

    -- More than 20 resolvable bars end as all lanes (LIMIT 21 below), and resolving thousands takes
    -- ten times as long as writing them. Stop at the first 101 changed rows. If at most 20 of them
    -- resolve, this may mark more lanes than before, which is safe but wider.
    IF kind = 'Override' AND TG_OP IN ('INSERT', 'UPDATE') THEN
        IF TG_OP = 'INSERT' THEN
            changes_query := 'SELECT 1 FROM new_rows LIMIT 101';
        ELSE
            changes_query := 'SELECT 1 FROM new_rows n JOIN old_rows o ON o."id" = n."id"
                WHERE to_jsonb(n) - $1 IS DISTINCT FROM to_jsonb(o) - $1 LIMIT 101';
        END IF;
        EXECUTE format('SELECT count(*) > 100 FROM (%s) c', changes_query) INTO many USING ignored;
        IF many THEN
            PERFORM queue_planning_board_lane_changes('{"all_lanes":true}');
            RETURN NULL;
        END IF;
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
