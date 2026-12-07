BEGIN;

-- Match String.trim() in grinding-planning-board/shared.ts.
CREATE OR REPLACE FUNCTION planning_board_lane_trim(value text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$
  SELECT btrim(value, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
$$;

CREATE OR REPLACE FUNCTION planning_board_lane_resource_cd(value text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT coalesce(nullif(upper(planning_board_lane_trim(value) COLLATE pg_catalog."und-x-icu"), ''), '未設定');
$$;

CREATE TABLE IF NOT EXISTS "ProductionScheduleGrindingPlanningBoardLaneVersion" (
    "csvDashboardId" TEXT NOT NULL,
    "siteKey" TEXT NOT NULL,
    "resourceCd" TEXT NOT NULL,
    "version" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PSPlanningLaneVersion_pkey" PRIMARY KEY ("csvDashboardId", "siteKey", "resourceCd"),
    CONSTRAINT "PSPlanningLaneVersion_dashboard_fkey" FOREIGN KEY ("csvDashboardId")
      REFERENCES "CsvDashboard"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PSPlanningLaneVersion_nonnegative" CHECK ("version" >= 0),
    CONSTRAINT "PSPlanningLaneVersion_resource_key" CHECK (
      ("siteKey" = '' AND "resourceCd" = '') OR "resourceCd" = planning_board_lane_resource_cd("resourceCd")
    )
);

COMMIT;

-- Backfill before taking trigger DDL locks. Large source tables are read only.
BEGIN;
INSERT INTO "ProductionScheduleGrindingPlanningBoardLaneVersion" ("csvDashboardId", "siteKey", "resourceCd")
SELECT "id", '', '' FROM "CsvDashboard"
ON CONFLICT DO NOTHING;

WITH recorded_sites AS (
    SELECT "csvDashboardId", "siteKey" FROM "ProductionScheduleGrindingPlanningBoardState"
    UNION SELECT "csvDashboardId", "siteKey" FROM "ProductionScheduleGrindingPlanningBoardOverride"
    UNION SELECT "csvDashboardId", "siteKey" FROM "ProductionScheduleGrindingPlanningBoardTestBar"
    UNION SELECT "csvDashboardId", "siteKey" FROM "ProductionScheduleGrindingPlanningBoardArrival"
    UNION SELECT "csvDashboardId", "siteKey" FROM "ProductionScheduleGrindingPlanningBoardFirstProcessArrival"
    UNION SELECT "csvDashboardId", "siteKey" FROM "ProductionScheduleGrindingPlanningBoardDueScope"
), dashboards AS (
    SELECT "id" AS "csvDashboardId" FROM "CsvDashboard" WHERE "id" = '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01'
    UNION SELECT "csvDashboardId" FROM recorded_sites
    UNION SELECT "csvDashboardId" FROM "ProductionScheduleSessakuPieceSet"
), sites AS (
    SELECT d."csvDashboardId", s."key" AS "siteKey" FROM dashboards d CROSS JOIN "Site" s
    UNION SELECT "csvDashboardId", "siteKey" FROM recorded_sites
), master_resources AS (
    SELECT DISTINCT planning_board_lane_resource_cd("resourceCd") AS "resourceCd"
    FROM "ProductionScheduleResourceMaster"
    WHERE planning_board_lane_trim("resourceCd") <> ''
      AND planning_board_lane_resource_cd("resourceGroupCd") NOT LIKE 'S-%'
      AND planning_board_lane_resource_cd("resourceCd") NOT IN ('582', '583')
), csv_resources AS (
    SELECT DISTINCT r."csvDashboardId", r."rowData"->>'FSIGENCD' AS raw_cd
    FROM "CsvDashboardRow" r JOIN dashboards d ON d."csvDashboardId" = r."csvDashboardId"
), shared_resources AS (
    SELECT "csvDashboardId", planning_board_lane_resource_cd(raw_cd) AS "resourceCd" FROM csv_resources
    UNION SELECT "csvDashboardId", planning_board_lane_resource_cd("fsigencd") FROM "ProductionScheduleSessakuPieceSet"
    UNION
    SELECT s."csvDashboardId", planning_board_lane_resource_cd(source.cd)
    FROM "ProductionScheduleSessakuPieceOpSplit" o
    JOIN "ProductionScheduleSessakuPiece" p ON p."id" = o."pieceId"
    JOIN "ProductionScheduleSessakuPieceSet" s ON s."id" = p."pieceSetId"
    CROSS JOIN LATERAL (VALUES (o."sourceResourceCd"), (o."leadingSourceResourceCd")) source(cd)
    WHERE source.cd IS NOT NULL
), keys AS (
    SELECT s."csvDashboardId", s."siteKey", m."resourceCd"
    FROM sites s CROSS JOIN master_resources m
    LEFT JOIN "ProductionScheduleResourceCategoryConfig" local_config
      ON local_config."csvDashboardId" = s."csvDashboardId" AND local_config."location" = s."siteKey"
    LEFT JOIN "ProductionScheduleResourceCategoryConfig" shared_config
      ON shared_config."csvDashboardId" = s."csvDashboardId" AND shared_config."location" = 'shared'
    WHERE m."resourceCd" IN ('305', '581', '584', '585', '586', '587', '588', '589')
      OR NOT EXISTS (
        SELECT 1
        FROM unnest(CASE
          WHEN cardinality(coalesce(local_config."cuttingExcludedResourceCds", shared_config."cuttingExcludedResourceCds")) > 0
            THEN coalesce(local_config."cuttingExcludedResourceCds", shared_config."cuttingExcludedResourceCds")
          ELSE ARRAY['10', 'MSZ']
        END) AS excluded(cd)
        WHERE planning_board_lane_resource_cd(excluded.cd) = m."resourceCd"
      )
    UNION
    SELECT s."csvDashboardId", s."siteKey", r."resourceCd"
    FROM sites s JOIN shared_resources r ON r."csvDashboardId" = s."csvDashboardId"
    UNION SELECT "csvDashboardId", "siteKey", '未設定' FROM sites
    UNION
    SELECT "csvDashboardId", "siteKey", planning_board_lane_resource_cd("overrideResourceCd")
    FROM "ProductionScheduleGrindingPlanningBoardOverride"
    UNION
    SELECT "csvDashboardId", "siteKey", planning_board_lane_resource_cd("resourceCd")
    FROM "ProductionScheduleGrindingPlanningBoardTestBar"
)
INSERT INTO "ProductionScheduleGrindingPlanningBoardLaneVersion" ("csvDashboardId", "siteKey", "resourceCd")
SELECT "csvDashboardId", "siteKey", "resourceCd" FROM keys
ON CONFLICT DO NOTHING;
COMMIT;

CREATE OR REPLACE FUNCTION planning_board_lane_decode_row_key(item_key text)
RETURNS text[] LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE
AS $$
DECLARE
    encoded text := translate(substr(item_key, 5), '-_', '+/');
    parts jsonb;
BEGIN
    IF left(item_key, 4) <> 'row:' THEN
        RETURN NULL;
    END IF;
    parts := convert_from(decode(rpad(encoded, (length(encoded) + 3) / 4 * 4, '='), 'base64'), 'UTF8')::jsonb;
    IF jsonb_typeof(parts) = 'array' THEN
        IF jsonb_array_length(parts) IN (4, 5)
           AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(parts) p(value) WHERE jsonb_typeof(p.value) <> 'string') THEN
            RETURN ARRAY(SELECT value FROM jsonb_array_elements_text(parts) WITH ORDINALITY p(value, n) ORDER BY n);
        END IF;
    END IF;
    RETURN NULL;
EXCEPTION WHEN data_exception THEN
    -- Old or malformed keys must be handled by the scope fallback.
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION planning_board_lane_csv_key(row_data jsonb)
RETURNS text[] LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$
    SELECT ARRAY[coalesce(row_data->>'FSEIBAN', ''), coalesce(row_data->>'FHINCD', ''),
                 coalesce(row_data->>'FSIGENCD', ''), coalesce(row_data->>'FKOJUN', ''),
                 coalesce(row_data->>'ProductNo', '')];
$$;

CREATE OR REPLACE FUNCTION planning_board_lane_row_item(key_parts text[])
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$
    SELECT 'row:' || rtrim(translate(encode(convert_to(array_to_json(key_parts)::text, 'UTF8'), 'base64'), E'+/\n', '-_'), '=');
$$;

CREATE OR REPLACE FUNCTION bump_planning_board_lane_versions()
RETURNS trigger LANGUAGE plpgsql
AS $$
DECLARE
    kind text := TG_ARGV[0];
    ignored text[] := ARRAY['createdAt', 'updatedAt', 'version'];
    old_query text := 'SELECT to_jsonb(r) - $1 AS data FROM old_rows r';
    new_query text := 'SELECT to_jsonb(r) - $1 AS data FROM new_rows r';
    changes_query text;
    changes jsonb;
BEGIN
    -- TestBar.id is the identity of the displayed bar. The other surrogate ids are bookkeeping.
    IF kind <> 'TestBar' THEN
        ignored := array_append(ignored, 'id');
    END IF;

    IF TG_OP = 'INSERT' THEN
        changes_query := format('SELECT data, false AS is_before FROM (%s) n', new_query);
    ELSIF TG_OP = 'DELETE' THEN
        changes_query := format('SELECT data, true AS is_before FROM (%s) o', old_query);
    ELSE
        changes_query := format(
            'SELECT data, true AS is_before FROM (%1$s EXCEPT %2$s) o
             UNION ALL SELECT data, false AS is_before FROM (%2$s EXCEPT %1$s) n', old_query, new_query);
    END IF;

    -- Keep both sides of changed rows, projecting only the columns used for lane resolution.
    EXECUTE format($query$
        SELECT jsonb_agg(DISTINCT jsonb_build_object(
            'dashboard', coalesce(c.data->>'csvDashboardId', src."csvDashboardId"),
            'site', CASE WHEN $2 IN ('Mount', 'CompletionBlink') THEN NULL ELSE c.data->>'siteKey' END,
            'source_row', c.data->>'sourceRowId',
            'item', c.data->>'itemKey',
            'seiban', c.data->>'fseiban',
            'resource', coalesce(c.data->>'resourceCd', c.data->>'overrideResourceCd'),
            'is_before', c.is_before))
        FROM (%s) c
        LEFT JOIN "CsvDashboardRow" src ON src."id" = c.data->>'sourceRowId'
    $query$, changes_query) INTO changes USING ignored, kind;

    IF changes IS NULL THEN
        RETURN NULL;
    END IF;

    IF kind <> 'TestBar' THEN
        -- Separate command so READ COMMITTED enumerates lanes after a waiting registration commits.
        -- A cascade can remove the source row before its Mount/Blink DELETE trigger runs.
        PERFORM 1
        FROM "ProductionScheduleGrindingPlanningBoardLaneVersion" gate
        WHERE gate."resourceCd" = '' AND gate."siteKey" = ''
          AND EXISTS (
            SELECT 1 FROM jsonb_to_recordset(changes) c(dashboard text)
            WHERE c.dashboard = gate."csvDashboardId" OR c.dashboard IS NULL
          )
        ORDER BY gate."csvDashboardId", gate."siteKey", gate."resourceCd"
        FOR SHARE OF gate;
    END IF;

    WITH RECURSIVE requests AS (
        SELECT ord AS request_id, c.*,
            coalesce(substring(c.item FROM '^piece:([^:]+)$'),
                     substring(c.item FROM '^pieceops:([^:]+):[1-9][0-9]*$')) AS piece_id,
            substring(c.item FROM '^pieceops:[^:]+:([1-9][0-9]*)$') AS range_no
        FROM ROWS FROM (jsonb_to_recordset(changes)
            AS (dashboard text, site text, source_row text, item text, seiban text, resource text, is_before boolean))
            WITH ORDINALITY AS c(dashboard, site, source_row, item, seiban, resource, is_before, ord)
    ), request_keys AS (
        SELECT q.*,
            CASE WHEN s."id" IS NOT NULL THEN ARRAY[s."fseiban", s."fhincd", s."fsigencd", s."fkojun", s."productNo"]
                 ELSE planning_board_lane_decode_row_key(q.item) END AS logical_key
        FROM requests q
        LEFT JOIN "ProductionScheduleSessakuPiece" p ON p."id" = q.piece_id
          AND (q.range_no IS NULL OR EXISTS (
              SELECT 1 FROM "ProductionScheduleSessakuPieceOpSplit" split
              WHERE split."pieceId" = p."id" AND split."fromOpNo"::text = q.range_no
          ))
        LEFT JOIN "ProductionScheduleSessakuPieceSet" s
          ON s."id" = p."pieceSetId" AND s."csvDashboardId" = q.dashboard
        WHERE kind NOT IN ('State', 'TestBar') AND q.dashboard IS NOT NULL
    ), parents AS (
        -- Include all raw candidates for legacy 4-element keys. Do not pick a winner in the trigger.
        SELECT DISTINCT q.request_id, planning_board_lane_csv_key(src."rowData") AS logical_key
        FROM request_keys q
        JOIN "CsvDashboardRow" src ON src."csvDashboardId" = q.dashboard
          AND (btrim(src."rowData"->>'FSEIBAN') = btrim(coalesce(q.logical_key[1], q.seiban))
               OR (src."rowData"->>'FSEIBAN' IS NULL AND q.logical_key[1] = ''))
          AND (q.source_row IS NULL OR src."id" = q.source_row)
        WHERE (q.seiban IS NOT NULL AND src."rowData"->>'FSEIBAN' = q.seiban)
           OR ((planning_board_lane_csv_key(src."rowData"))[1:cardinality(q.logical_key)] = q.logical_key)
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
    ), item_sites AS (
        SELECT i.*, q.dashboard, q.site
        FROM items i JOIN requests q USING (request_id) WHERE q.site IS NOT NULL
        UNION
        SELECT i.*, q.dashboard, sites."siteKey"
        FROM items i JOIN requests q USING (request_id)
        CROSS JOIN LATERAL (
            SELECT DISTINCT v."siteKey" FROM "ProductionScheduleGrindingPlanningBoardLaneVersion" v
            WHERE v."csvDashboardId" = q.dashboard AND v."resourceCd" <> ''
        ) sites
        WHERE q.site IS NULL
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
        SELECT i.dashboard, i.site, planning_board_lane_resource_cd(
            CASE WHEN own."itemKey" IS NOT NULL THEN coalesce(own."overrideResourceCd", i.original)
                 ELSE coalesce(parent."overrideResourceCd", i.original) END)
        FROM item_sites i
        LEFT JOIN "ProductionScheduleGrindingPlanningBoardOverride" own
          ON (own."csvDashboardId", own."siteKey", own."itemKey") = (i.dashboard, i.site, i.item)
        LEFT JOIN "ProductionScheduleGrindingPlanningBoardOverride" parent
          ON (parent."csvDashboardId", parent."siteKey", parent."itemKey") = (i.dashboard, i.site, i.parent_item)
        UNION
        SELECT i.dashboard, i.site, planning_board_lane_resource_cd(i.original)
        FROM item_sites i WHERE kind IN ('Override', 'DueScope')
        UNION
        -- An inserted piece override replaces the entire parent override, even with a NULL resource.
        SELECT i.dashboard, i.site, planning_board_lane_resource_cd(parent."overrideResourceCd")
        FROM item_sites i JOIN requests q USING (request_id)
        JOIN "ProductionScheduleGrindingPlanningBoardOverride" parent
          ON (parent."csvDashboardId", parent."siteKey", parent."itemKey") = (i.dashboard, i.site, i.parent_item)
        WHERE kind = 'Override' AND i.item = q.item AND i.item <> i.parent_item
          AND parent."overrideResourceCd" IS NOT NULL AND NOT q.is_before
          AND NOT EXISTS (
            SELECT 1 FROM requests previous
            WHERE previous.is_before AND (previous.dashboard, previous.site, previous.item) = (q.dashboard, q.site, q.item)
          )
    ), locked AS MATERIALIZED (
        SELECT lane."csvDashboardId", lane."siteKey", lane."resourceCd"
        FROM "ProductionScheduleGrindingPlanningBoardLaneVersion" lane
        WHERE lane."resourceCd" <> '' AND EXISTS (
            SELECT 1 FROM targets t
            WHERE (t.dashboard = lane."csvDashboardId" OR t.dashboard IS NULL)
              AND (t.site = lane."siteKey" OR t.site IS NULL)
              AND (t.resource = lane."resourceCd" OR t.resource IS NULL)
        )
        ORDER BY lane."csvDashboardId", lane."siteKey", lane."resourceCd"
        FOR NO KEY UPDATE OF lane
    )
    UPDATE "ProductionScheduleGrindingPlanningBoardLaneVersion" lane
    SET "version" = lane."version" + 1, "updatedAt" = statement_timestamp()
    FROM locked l
    WHERE (lane."csvDashboardId", lane."siteKey", lane."resourceCd") = (l."csvDashboardId", l."siteKey", l."resourceCd");

    RETURN NULL;
END;
$$;

BEGIN;
SET LOCAL statement_timeout = '5s';
DO $$
DECLARE
    kind text;
    operation text;
    transition_tables text;
BEGIN
    FOREACH kind IN ARRAY ARRAY['State', 'Override', 'TestBar', 'Arrival', 'FirstProcessArrival',
                                 'Mount', 'CompletionBlink', 'DueScope'] LOOP
        FOREACH operation IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE'] LOOP
            transition_tables := CASE operation
                WHEN 'INSERT' THEN 'NEW TABLE AS new_rows'
                WHEN 'DELETE' THEN 'OLD TABLE AS old_rows'
                ELSE 'OLD TABLE AS old_rows NEW TABLE AS new_rows'
            END;
            EXECUTE format(
                'CREATE OR REPLACE TRIGGER %I AFTER %s ON %I REFERENCING %s FOR EACH STATEMENT
                 EXECUTE FUNCTION bump_planning_board_lane_versions(%L)',
                'planning_lane_version_' || lower(operation), operation,
                'ProductionScheduleGrindingPlanningBoard' || kind, transition_tables, kind
            );
        END LOOP;
    END LOOP;
END;
$$;
COMMIT;
