BEGIN;
SET LOCAL lock_timeout = '2s';

-- Match String.trim() in grinding-planning-board/shared.ts.
CREATE OR REPLACE FUNCTION planning_board_lane_trim(value text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$
  SELECT pg_catalog.btrim(value, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
$$;

CREATE OR REPLACE FUNCTION planning_board_lane_resource_cd(value text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT coalesce(nullif(pg_catalog.upper(public.planning_board_lane_trim(value) COLLATE pg_catalog."und-x-icu"), ''), '未設定');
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
      ("siteKey" = '' AND "resourceCd" = '')
      OR ("siteKey" <> '' AND "resourceCd" = public.planning_board_lane_resource_cd("resourceCd"))
    )
);

COMMIT;

-- Backfill before taking trigger DDL locks. Large source tables are read only.
BEGIN;
INSERT INTO "ProductionScheduleGrindingPlanningBoardLaneVersion" ("csvDashboardId", "siteKey", "resourceCd")
SELECT "id", '', '' FROM "CsvDashboard"
ON CONFLICT DO NOTHING;

WITH mounted_resources AS (
    SELECT src."csvDashboardId", m."siteKey", m."resourceCd"
    FROM "ProductionScheduleGrindingPlanningBoardMount" m
    JOIN "CsvDashboardRow" src ON src."id" = m."sourceRowId"
    UNION
    SELECT src."csvDashboardId", NULL, b."resourceCd"
    FROM "ProductionScheduleGrindingPlanningBoardCompletionBlink" b
    JOIN "CsvDashboardRow" src ON src."id" = b."sourceRowId"
), recorded_sites AS (
    SELECT "csvDashboardId", "siteKey" FROM "ProductionScheduleGrindingPlanningBoardState"
    UNION SELECT "csvDashboardId", "siteKey" FROM "ProductionScheduleGrindingPlanningBoardOverride"
    UNION SELECT "csvDashboardId", "siteKey" FROM "ProductionScheduleGrindingPlanningBoardTestBar"
    UNION SELECT "csvDashboardId", "siteKey" FROM "ProductionScheduleGrindingPlanningBoardArrival"
    UNION SELECT "csvDashboardId", "siteKey" FROM "ProductionScheduleGrindingPlanningBoardFirstProcessArrival"
    UNION SELECT "csvDashboardId", "siteKey" FROM "ProductionScheduleGrindingPlanningBoardDueScope"
    UNION SELECT "csvDashboardId", "siteKey" FROM mounted_resources WHERE "siteKey" IS NOT NULL
), dashboards AS (
    SELECT "id" AS "csvDashboardId" FROM "CsvDashboard" WHERE "id" = '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01'
    UNION SELECT "csvDashboardId" FROM recorded_sites
    UNION SELECT "csvDashboardId" FROM "ProductionScheduleSessakuPieceSet"
    UNION SELECT "csvDashboardId" FROM mounted_resources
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
    UNION SELECT "csvDashboardId", planning_board_lane_resource_cd("resourceCd") FROM mounted_resources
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
SELECT "csvDashboardId", "siteKey", "resourceCd" FROM keys WHERE "siteKey" <> ''
ON CONFLICT DO NOTHING;
COMMIT;

CREATE OR REPLACE FUNCTION planning_board_lane_decode_row_key(item_key text)
RETURNS text[] LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE
SET search_path = pg_catalog, public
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
    SELECT ARRAY[coalesce(pg_catalog.jsonb_extract_path_text(row_data, 'FSEIBAN'), ''),
                 coalesce(pg_catalog.jsonb_extract_path_text(row_data, 'FHINCD'), ''),
                 coalesce(pg_catalog.jsonb_extract_path_text(row_data, 'FSIGENCD'), ''),
                 coalesce(pg_catalog.jsonb_extract_path_text(row_data, 'FKOJUN'), ''),
                 coalesce(pg_catalog.jsonb_extract_path_text(row_data, 'ProductNo'), '')];
$$;

CREATE OR REPLACE FUNCTION planning_board_lane_row_item(key_parts text[])
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$
    SELECT 'row:' || pg_catalog.rtrim(pg_catalog.translate(
        pg_catalog.encode(pg_catalog.convert_to(pg_catalog.array_to_json(key_parts)::text, 'UTF8'), 'base64'), E'+/\n', '-_'), '=');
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

    IF TG_OP = 'TRUNCATE' THEN
        -- No transition rows exist. The table can contain multiple dashboards.
        changes := '[{}]'::jsonb;
    ELSE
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
    END IF;

    IF changes IS NULL THEN
        RETURN NULL;
    END IF;

    -- Take the registration gate before any lane locks. Hold it through commit so
    -- separate writes to the same dashboard cannot take its lanes in reverse order.
    -- READ COMMITTED enumerates lanes in a fresh snapshot after a waiting registration.
    -- A source-row cascade or TRUNCATE can leave the dashboard unknown.
    PERFORM 1
    FROM "ProductionScheduleGrindingPlanningBoardLaneVersion" gate
    WHERE gate."resourceCd" = '' AND gate."siteKey" = ''
      AND EXISTS (
        SELECT 1 FROM jsonb_to_recordset(changes) c(dashboard text)
        WHERE c.dashboard = gate."csvDashboardId" OR c.dashboard IS NULL
      )
    ORDER BY gate."csvDashboardId"
    FOR NO KEY UPDATE OF gate;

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

-- Commit each table's DDL before waiting for another table.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
CREATE OR REPLACE TRIGGER planning_lane_version_insert AFTER INSERT ON "ProductionScheduleGrindingPlanningBoardState"
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('State');
CREATE OR REPLACE TRIGGER planning_lane_version_update AFTER UPDATE ON "ProductionScheduleGrindingPlanningBoardState"
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('State');
CREATE OR REPLACE TRIGGER planning_lane_version_delete AFTER DELETE ON "ProductionScheduleGrindingPlanningBoardState"
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('State');
CREATE OR REPLACE TRIGGER planning_lane_version_truncate AFTER TRUNCATE ON "ProductionScheduleGrindingPlanningBoardState"
    FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions();
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
CREATE OR REPLACE TRIGGER planning_lane_version_insert AFTER INSERT ON "ProductionScheduleGrindingPlanningBoardOverride"
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('Override');
CREATE OR REPLACE TRIGGER planning_lane_version_update AFTER UPDATE ON "ProductionScheduleGrindingPlanningBoardOverride"
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('Override');
CREATE OR REPLACE TRIGGER planning_lane_version_delete AFTER DELETE ON "ProductionScheduleGrindingPlanningBoardOverride"
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('Override');
CREATE OR REPLACE TRIGGER planning_lane_version_truncate AFTER TRUNCATE ON "ProductionScheduleGrindingPlanningBoardOverride"
    FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions();
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
CREATE OR REPLACE TRIGGER planning_lane_version_insert AFTER INSERT ON "ProductionScheduleGrindingPlanningBoardTestBar"
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('TestBar');
CREATE OR REPLACE TRIGGER planning_lane_version_update AFTER UPDATE ON "ProductionScheduleGrindingPlanningBoardTestBar"
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('TestBar');
CREATE OR REPLACE TRIGGER planning_lane_version_delete AFTER DELETE ON "ProductionScheduleGrindingPlanningBoardTestBar"
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('TestBar');
CREATE OR REPLACE TRIGGER planning_lane_version_truncate AFTER TRUNCATE ON "ProductionScheduleGrindingPlanningBoardTestBar"
    FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions();
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
CREATE OR REPLACE TRIGGER planning_lane_version_insert AFTER INSERT ON "ProductionScheduleGrindingPlanningBoardArrival"
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('Arrival');
CREATE OR REPLACE TRIGGER planning_lane_version_update AFTER UPDATE ON "ProductionScheduleGrindingPlanningBoardArrival"
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('Arrival');
CREATE OR REPLACE TRIGGER planning_lane_version_delete AFTER DELETE ON "ProductionScheduleGrindingPlanningBoardArrival"
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('Arrival');
CREATE OR REPLACE TRIGGER planning_lane_version_truncate AFTER TRUNCATE ON "ProductionScheduleGrindingPlanningBoardArrival"
    FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions();
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
CREATE OR REPLACE TRIGGER planning_lane_version_insert AFTER INSERT ON "ProductionScheduleGrindingPlanningBoardFirstProcessArrival"
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('FirstProcessArrival');
CREATE OR REPLACE TRIGGER planning_lane_version_update AFTER UPDATE ON "ProductionScheduleGrindingPlanningBoardFirstProcessArrival"
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('FirstProcessArrival');
CREATE OR REPLACE TRIGGER planning_lane_version_delete AFTER DELETE ON "ProductionScheduleGrindingPlanningBoardFirstProcessArrival"
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('FirstProcessArrival');
CREATE OR REPLACE TRIGGER planning_lane_version_truncate AFTER TRUNCATE ON "ProductionScheduleGrindingPlanningBoardFirstProcessArrival"
    FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions();
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
CREATE OR REPLACE TRIGGER planning_lane_version_insert AFTER INSERT ON "ProductionScheduleGrindingPlanningBoardMount"
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('Mount');
CREATE OR REPLACE TRIGGER planning_lane_version_update AFTER UPDATE ON "ProductionScheduleGrindingPlanningBoardMount"
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('Mount');
CREATE OR REPLACE TRIGGER planning_lane_version_delete AFTER DELETE ON "ProductionScheduleGrindingPlanningBoardMount"
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('Mount');
CREATE OR REPLACE TRIGGER planning_lane_version_truncate AFTER TRUNCATE ON "ProductionScheduleGrindingPlanningBoardMount"
    FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions();
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
CREATE OR REPLACE TRIGGER planning_lane_version_insert AFTER INSERT ON "ProductionScheduleGrindingPlanningBoardCompletionBlink"
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('CompletionBlink');
CREATE OR REPLACE TRIGGER planning_lane_version_update AFTER UPDATE ON "ProductionScheduleGrindingPlanningBoardCompletionBlink"
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('CompletionBlink');
CREATE OR REPLACE TRIGGER planning_lane_version_delete AFTER DELETE ON "ProductionScheduleGrindingPlanningBoardCompletionBlink"
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('CompletionBlink');
CREATE OR REPLACE TRIGGER planning_lane_version_truncate AFTER TRUNCATE ON "ProductionScheduleGrindingPlanningBoardCompletionBlink"
    FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions();
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
CREATE OR REPLACE TRIGGER planning_lane_version_insert AFTER INSERT ON "ProductionScheduleGrindingPlanningBoardDueScope"
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('DueScope');
CREATE OR REPLACE TRIGGER planning_lane_version_update AFTER UPDATE ON "ProductionScheduleGrindingPlanningBoardDueScope"
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('DueScope');
CREATE OR REPLACE TRIGGER planning_lane_version_delete AFTER DELETE ON "ProductionScheduleGrindingPlanningBoardDueScope"
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('DueScope');
CREATE OR REPLACE TRIGGER planning_lane_version_truncate AFTER TRUNCATE ON "ProductionScheduleGrindingPlanningBoardDueScope"
    FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions();
COMMIT;
