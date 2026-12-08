BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '120s';
CREATE INDEX IF NOT EXISTS "PSGrindingPlanningOverride_piece_dashboard_idx"
    ON "ProductionScheduleGrindingPlanningBoardOverride" (split_part("itemKey", ':', 2), "csvDashboardId")
    WHERE split_part("itemKey", ':', 1) IN ('piece', 'pieceops');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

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

    IF queued IS NULL AND lane_targets IS NULL
       AND nullif(current_setting('planning_board.lane_a3', true), '') IS NULL THEN
        INSERT INTO "PlanningBoardLaneChange" ("flush") VALUES (true);
    END IF;
END;
$$;

-- Keep at most 20 dependency requests per dashboard/site. Supplement requests
-- already name exact resources and do not use this budget. All queues share one flush.
CREATE OR REPLACE FUNCTION queue_planning_board_lane_a3(changes jsonb)
RETURNS void LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    pending jsonb := nullif(current_setting('planning_board.lane_a3', true), '')::jsonb;
    merged jsonb;
BEGIN
    IF changes IS NULL OR current_setting('planning_board.lane_targets', true) = 'all' THEN
        RETURN;
    END IF;
    SELECT jsonb_agg(entry) INTO merged
    FROM (
        SELECT CASE WHEN count(*) FILTER (WHERE entry->>'kind' <> 'supplement') > 20 OR bool_or(entry->>'kind' = 'scope')
            THEN jsonb_build_array(jsonb_build_object('dashboard', dashboard, 'site', site, 'kind', 'scope'))
            ELSE jsonb_agg(entry) END AS entries
        FROM (
            SELECT DISTINCT entry, entry->>'dashboard' AS dashboard, entry->>'site' AS site
            FROM jsonb_array_elements(coalesce(pending, '[]') || changes) AS batch(entry)
            WHERE NOT (entry->>'dashboard' IS NOT DISTINCT FROM '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01'
                AND coalesce(current_setting('planning_board.lane_changes', true), '') = 'all')
        ) unique_entries
        GROUP BY dashboard, site
    ) scopes CROSS JOIN LATERAL jsonb_array_elements(scopes.entries) AS batch(entry);

    IF merged IS NULL THEN
        RETURN;
    END IF;
    IF pending IS NULL
       AND nullif(current_setting('planning_board.lane_changes', true), '') IS NULL
       AND nullif(current_setting('planning_board.lane_targets', true), '') IS NULL THEN
        INSERT INTO "PlanningBoardLaneChange" ("flush") VALUES (true);
    END IF;
    PERFORM set_config('planning_board.lane_a3', merged::text, true);
END;
$$;

CREATE OR REPLACE FUNCTION queue_planning_board_lane_a3_source()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    production_dashboard CONSTANT text := '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01';
    machine_name_source CONSTANT text := 'e2f3a4b5-c6d7-4e8f-9a0b-1c2d3e4f5a6b';
    kind text := TG_ARGV[0];
    lane_targets text := nullif(current_setting('planning_board.lane_targets', true), '');
    covered jsonb;
    ignored text[] := ARRAY['createdAt', 'updatedAt'];
    source_query text := 'SELECT to_jsonb(r) - $1 AS data FROM %s r';
    scope_dashboard text;
    scope_site text := 'NULL::text';
    scope_join text := '';
    old_query text;
    new_query text;
    source_ctes text := '';
    changes_query text;
    pair_changes_query text := 'SELECT NULL::text AS id WHERE false';
    pair_ignored text[];
    changes jsonb;
BEGIN
    IF lane_targets = 'all' THEN
        RETURN NULL;
    END IF;
    SELECT jsonb_agg(to_jsonb(s)) INTO covered FROM (
        SELECT production_dashboard AS dashboard, NULL::text AS site
        WHERE current_setting('planning_board.lane_changes', true) = 'all'
        UNION ALL
        SELECT dashboard, site
        FROM jsonb_to_recordset(lane_targets::jsonb) t(dashboard text, site text, resource text, kind text)
        WHERE t.resource IS NULL AND t.kind IS NULL
        UNION ALL
        SELECT dashboard, site
        FROM jsonb_to_recordset(nullif(current_setting('planning_board.lane_a3', true), '')::jsonb)
            t(dashboard text, site text, kind text)
        WHERE t.kind = 'scope'
    ) s;
    IF covered @> '[{"dashboard":null,"site":null}]' THEN
        RETURN NULL;
    END IF;

    IF TG_OP = 'TRUNCATE' THEN
        SELECT jsonb_build_array(jsonb_build_object('kind', 'scope', 'dashboard', d.dashboard)) INTO changes
        FROM (SELECT CASE WHEN kind = 'machine' THEN production_dashboard END AS dashboard) d
        WHERE NOT EXISTS (
            SELECT 1 FROM jsonb_to_recordset(covered) t(dashboard text, site text)
            WHERE (t.dashboard IS NULL OR t.dashboard = d.dashboard) AND t.site IS NULL
        );
    ELSE
        IF kind = 'master' THEN
            source_query := 'SELECT jsonb_build_object(''resourceCd'', r."resourceCd",
                ''resourceGroupCd'', r."resourceGroupCd") AS data FROM %s r';
        END IF;
        IF covered IS NOT NULL THEN
            -- Filter transition rows by their typed scope before building or comparing JSON.
            CASE
                WHEN kind IN ('piece', 'op', 'split') THEN
                    IF kind = 'piece' THEN
                        scope_join := ' LEFT JOIN "ProductionScheduleSessakuPieceSet" s ON s."id" = r."pieceSetId"';
                    ELSE
                        scope_join := ' LEFT JOIN "ProductionScheduleSessakuPiece" p ON p."id" = r."pieceId"'
                                   || ' LEFT JOIN "ProductionScheduleSessakuPieceSet" s ON s."id" = p."pieceSetId"';
                    END IF;
                    scope_dashboard := 's."csvDashboardId"';
                WHEN kind = 'op_minutes' THEN
                    scope_join := ' LEFT JOIN "ProductionScheduleGrindingPlanningBoardResourcePartMinutes" m ON m."id" = r."partMinutesId"';
                    scope_dashboard := 'm."csvDashboardId"';
                    scope_site := 'm."siteKey"';
                WHEN kind IN ('master', 'group', 'member') THEN
                    scope_dashboard := 'NULL::text';
                    IF kind <> 'master' THEN scope_site := 'r."siteKey"'; END IF;
                WHEN kind = 'machine' THEN
                    scope_dashboard := '$3';
                ELSE
                    scope_dashboard := 'r."csvDashboardId"';
                    CASE
                        WHEN kind IN ('pair', 'minutes', 'capacity') THEN scope_site := 'r."siteKey"';
                        WHEN kind = 'category' THEN scope_site := 'nullif(r."location", ''shared'')';
                        ELSE NULL;
                    END CASE;
            END CASE;
            source_query := source_query || scope_join || format(
                ' WHERE NOT EXISTS (SELECT 1 FROM jsonb_to_recordset($6) t(dashboard text, site text)
                    WHERE (t.dashboard IS NULL OR t.dashboard = %s) AND (t.site IS NULL OR t.site = %s))',
                scope_dashboard, scope_site);
        END IF;
        old_query := format(source_query, 'old_rows');
        new_query := format(source_query, 'new_rows');
        IF kind IN ('set', 'piece', 'op', 'split', 'history') THEN
            -- Source publication can increment a set's write token without changing
            -- its projection. Completion timestamps alone likewise have no effect.
            ignored := ignored || ARRAY['completedAt', 'version', 'nextPosition'];
        END IF;
        IF kind = 'set' THEN
            ignored := ignored || 'autoUnitSplitHeldAt'::text;
        END IF;
        IF TG_OP = 'UPDATE' AND kind IN ('set', 'piece') THEN
            source_ctes := format('old_data AS MATERIALIZED (%s), new_data AS MATERIALIZED (%s),', old_query, new_query);
            old_query := 'SELECT data FROM old_data';
            new_query := 'SELECT data FROM new_data';
            pair_ignored := CASE WHEN kind = 'piece' THEN ARRAY['position', 'quantity']
                ELSE ARRAY['plannedQuantity', 'quantityWarning'] END;
            pair_changes_query := 'SELECT coalesce(o.data, n.data)->>''id'' AS id
                FROM old_data o FULL JOIN new_data n ON o.data->>''id'' = n.data->>''id''
                WHERE (o.data - $7) IS DISTINCT FROM (n.data - $7)';
        END IF;
        CASE TG_OP
            WHEN 'INSERT' THEN changes_query := new_query;
            WHEN 'DELETE' THEN changes_query := old_query;
            WHEN 'UPDATE' THEN changes_query := format(
                '(%1$s EXCEPT ALL %2$s) UNION ALL (%2$s EXCEPT ALL %1$s)', old_query, new_query);
        END CASE;

        EXECUTE format($query$
            WITH %s changed AS (
                SELECT c.data,
                    coalesce(c.data->>'csvDashboardId', piece_set."csvDashboardId", minutes."csvDashboardId",
                        CASE WHEN $2 = 'machine' THEN $3 END) AS dashboard,
                    coalesce(c.data->>'siteKey', minutes."siteKey",
                        nullif(c.data->>'location', 'shared')) AS site,
                    coalesce(c.data->>'resourceCd', c.data->>'fkoteicd', minutes."resourceCd") AS resource,
                    coalesce(c.data->>'fhincd', minutes."fhincd") AS part,
                    coalesce(c.data->>'pieceSetId', piece."pieceSetId",
                        CASE WHEN $2 = 'set' THEN c.data->>'id' END) AS set_id,
                    coalesce(c.data->>'pieceId', CASE WHEN $2 = 'piece' THEN c.data->>'id' END) AS piece_id
                FROM (%s) c
                LEFT JOIN "ProductionScheduleSessakuPiece" piece ON piece."id" = c.data->>'pieceId'
                LEFT JOIN "ProductionScheduleSessakuPieceSet" piece_set
                    ON piece_set."id" = coalesce(c.data->>'pieceSetId', piece."pieceSetId")
                LEFT JOIN "ProductionScheduleGrindingPlanningBoardResourcePartMinutes" minutes
                    ON minutes."id" = c.data->>'partMinutesId'
                WHERE $2 <> 'machine' OR c.data->>'sourceCsvDashboardId' = $4
            ), pair_changes AS MATERIALIZED (%s), requests AS (
                SELECT dashboard, site, resource, part, set_id,
                    CASE WHEN $2 IN ('op', 'split') OR ($2 = 'piece' AND ($5 = 'DELETE' OR NOT EXISTS (
                        SELECT 1 FROM "ProductionScheduleSessakuPiece" live WHERE live."id" = changed.piece_id
                    ))) THEN piece_id END AS piece_id,
                    CASE WHEN $2 IN ('set', 'history') THEN
                        ARRAY[data->>'fseiban', data->>'fhincd', data->>'fsigencd', data->>'fkojun', data->>'productNo']
                    END AS key,
                    CASE WHEN $2 = 'machine' THEN data->>'fseiban' END AS seiban,
                    CASE WHEN $2 = 'pair' THEN ARRAY[data->>'firstPartCode', data->>'secondPartCode'] END AS pair,
                    coalesce(data->>'groupId', CASE WHEN $2 = 'group' THEN data->>'id' END) AS group_id,
                    CASE WHEN $2 = 'split' THEN data->>'fromOpNo' END AS range_no,
                    $2 IN ('op', 'split', 'history') OR ($2 IN ('set', 'piece')
                        AND ($5 <> 'UPDATE' OR EXISTS (SELECT 1 FROM pair_changes pc WHERE pc.id = data->>'id'))) AS pair_change
                FROM changed
                WHERE dashboard IS NOT NULL OR $2 IN ('master', 'group', 'member')
                UNION ALL
                -- Cascading deletes can run after the set is gone. The set trigger
                -- supplies the old logical key; the deleted piece still identifies its overrides.
                SELECT o."csvDashboardId", o."siteKey", o."overrideResourceCd", NULL, NULL, NULL,
                    NULL, NULL, NULL, NULL, NULL, false
                FROM changed c
                JOIN "ProductionScheduleGrindingPlanningBoardOverride" o
                  ON split_part(o."itemKey", ':', 2) = c.piece_id
                 AND split_part(o."itemKey", ':', 1) IN ('piece', 'pieceops')
                WHERE $2 = 'piece' AND c.dashboard IS NULL AND o."overrideResourceCd" IS NOT NULL
            ), scoped AS (
                SELECT dashboard, site, to_jsonb(r) || jsonb_build_object('kind', $2) AS entry
                FROM requests r
            )
            SELECT jsonb_agg(entry) FROM (
                SELECT scope.dashboard, scope.site, limited.entry
                FROM (SELECT DISTINCT dashboard, site FROM scoped) scope
                CROSS JOIN LATERAL (
                    SELECT DISTINCT entry FROM scoped r
                    WHERE r.dashboard IS NOT DISTINCT FROM scope.dashboard AND r.site IS NOT DISTINCT FROM scope.site
                    LIMIT 21
                ) limited
            ) batch
        $query$, source_ctes, changes_query, pair_changes_query) INTO changes
        USING ignored, kind, production_dashboard, machine_name_source, TG_OP, covered, pair_ignored;

        IF kind IN ('part', 'pair') AND changes IS NOT NULL THEN
            -- Probe CSV before the deferred flush takes registration gates. Keep logical keys
            -- so that placements can still be resolved against the fresh snapshot at flush.
            WITH requests AS (
                SELECT *
                FROM jsonb_to_recordset(changes) r(dashboard text, site text, part text, pair text[])
            ), scopes AS (
                SELECT dashboard, site, count(*) > 20 AS overflow FROM requests GROUP BY dashboard, site
            ), parts AS (
                SELECT DISTINCT r.dashboard, r.site, planning_board_lane_trim(p.code) AS code
                FROM requests r CROSS JOIN LATERAL unnest(coalesce(r.pair, ARRAY[r.part])) p(code)
            )
            SELECT jsonb_agg(entry) INTO changes
            FROM (
                SELECT jsonb_build_object('dashboard', s.dashboard, 'site', s.site, 'kind', 'scope') AS entry
                FROM scopes s WHERE s.overflow
                UNION ALL
                SELECT jsonb_build_object('dashboard', s.dashboard, 'site', s.site, 'kind', kind, 'keys', matched.keys)
                FROM scopes s
                CROSS JOIN LATERAL (
                    SELECT jsonb_agg(DISTINCT jsonb_build_object('key', planning_board_lane_csv_key(src."rowData"))) AS keys
                    FROM "CsvDashboardRow" src
                    WHERE src."csvDashboardId" = s.dashboard AND planning_board_lane_trim(src."rowData"->>'FHINCD') IN (
                        SELECT p.code FROM parts p WHERE p.dashboard = s.dashboard AND p.site IS NOT DISTINCT FROM s.site
                    )
                ) matched
                WHERE NOT s.overflow AND matched.keys IS NOT NULL
            ) resolved;
        END IF;
    END IF;

    PERFORM queue_planning_board_lane_a3(changes);
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION resolve_planning_board_lane_a3(requests jsonb, pair_seeds jsonb)
RETURNS TABLE(dashboard text, site text, resource text) LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
    WITH RECURSIVE changes AS MATERIALIZED (
        SELECT * FROM jsonb_to_recordset(requests) r(
            dashboard text, site text, resource text, part text, set_id text, piece_id text,
            key text[], keys jsonb, seiban text, group_id text, range_no text, kind text, pair_change boolean
        )
    ), machine_keys AS MATERIALIZED (
        SELECT DISTINCT c.dashboard, c.site, planning_board_lane_csv_key(src."rowData") AS key
        FROM changes c
        CROSS JOIN LATERAL (
            SELECT r."rowData" FROM "CsvDashboardRow" r WHERE r."csvDashboardId" = c.dashboard
              AND planning_board_lane_trim(r."rowData"->>'FSEIBAN') = planning_board_lane_trim(c.seiban)
            OFFSET 0
        ) src
        WHERE c.kind = 'machine'
    ), logical_keys AS MATERIALIZED (
        SELECT c.dashboard, c.site, c.key, c.pair_change FROM changes c WHERE c.key IS NOT NULL
        UNION
        SELECT c.dashboard, c.site, k.key, false
        FROM changes c CROSS JOIN LATERAL jsonb_to_recordset(c.keys) k(key text[])
        UNION
        SELECT m.dashboard, m.site, m.key, false FROM machine_keys m
    ), set_seeds AS (
        SELECT l.dashboard, l.site, s."id", l.pair_change
        FROM logical_keys l JOIN "ProductionScheduleSessakuPieceSet" s ON s."csvDashboardId" = l.dashboard
          AND (s."fseiban", s."fhincd", s."fsigencd", s."fkojun", s."productNo") =
              (l.key[1], l.key[2], l.key[3], l.key[4], l.key[5])
        UNION
        SELECT c.dashboard, c.site, c.set_id, c.pair_change FROM changes c WHERE c.set_id IS NOT NULL AND c.kind NOT IN ('op', 'split')
        UNION
        SELECT c.dashboard, c.site, child."id", c.pair_change FROM changes c
        JOIN "ProductionScheduleSessakuPieceSet" child
          ON child."sourcePieceSetId" = c.set_id AND child."csvDashboardId" = c.dashboard
        WHERE c.kind IN ('op', 'split')
    ), related_sets AS (
        SELECT s.dashboard, s.site, s."id", s.pair_change FROM set_seeds s
        UNION
        SELECT parent.dashboard, parent.site, child."id", parent.pair_change
        FROM related_sets parent JOIN "ProductionScheduleSessakuPieceSet" child
          ON child."sourcePieceSetId" = parent."id" AND child."csvDashboardId" = parent.dashboard
    ), related_pieces AS (
        SELECT s.dashboard, s.site, p."id", p."pieceSetId", s.pair_change
        FROM related_sets s JOIN "ProductionScheduleSessakuPiece" p ON p."pieceSetId" = s."id"
        UNION
        SELECT c.dashboard, c.site, c.piece_id, c.set_id, c.pair_change FROM changes c WHERE c.piece_id IS NOT NULL
        UNION
        SELECT parent.dashboard, parent.site, child."id", child."pieceSetId", parent.pair_change
        FROM related_pieces parent JOIN "ProductionScheduleSessakuPiece" child ON child."sourcePieceId" = parent."id"
        JOIN "ProductionScheduleSessakuPieceSet" s
          ON s."id" = child."pieceSetId" AND s."csvDashboardId" = parent.dashboard
    ), parent_keys AS MATERIALIZED (
        SELECT l.dashboard, l.site, l.key, l.pair_change FROM logical_keys l
        UNION
        SELECT seed.dashboard, seed.site, ARRAY[s."fseiban", s."fhincd", s."fsigencd", s."fkojun", s."productNo"], seed.pair_change
        FROM (
            SELECT t.dashboard, t.site, t."id", t.pair_change FROM related_sets t
            UNION
            SELECT t.dashboard, t.site, t."pieceSetId", t.pair_change FROM related_pieces t
        ) seed JOIN "ProductionScheduleSessakuPieceSet" s ON s."id" = seed."id"
    ), pairing_keys AS (
        SELECT p.dashboard, p.site, p.key FROM parent_keys p WHERE p.pair_change
        UNION
        SELECT * FROM jsonb_to_recordset(pair_seeds) AS p(dashboard text, site text, key text[])
    ), counterparts AS MATERIALIZED (
        SELECT DISTINCT p.dashboard, pair."siteKey" AS site, planning_board_lane_csv_key(src."rowData") AS key
        FROM pairing_keys p
        JOIN "ProductionScheduleGrindingPlanningBoardPair" pair
          ON pair."csvDashboardId" = p.dashboard AND (p.site IS NULL OR pair."siteKey" = p.site)
         AND planning_board_lane_trim(p.key[2]) IN (pair."firstPartCode", pair."secondPartCode")
        CROSS JOIN LATERAL (
            SELECT r."rowData" FROM "CsvDashboardRow" r WHERE r."csvDashboardId" = p.dashboard
              AND planning_board_lane_trim(r."rowData"->>'FSEIBAN') = planning_board_lane_trim(p.key[1])
              AND planning_board_lane_trim(r."rowData"->>'FKOJUN') = planning_board_lane_trim(p.key[4])
              AND planning_board_lane_trim(r."rowData"->>'FHINCD') =
                  CASE WHEN planning_board_lane_trim(p.key[2]) = pair."firstPartCode"
                       THEN pair."secondPartCode" ELSE pair."firstPartCode" END
            OFFSET 0
        ) src
    ), all_parents AS MATERIALIZED (
        SELECT p.dashboard, p.site, p.key FROM parent_keys p
        UNION SELECT p.dashboard, p.site, p.key FROM counterparts p
    ), all_pieces AS (
        SELECT p.dashboard, p.site, p."id" FROM related_pieces p
        UNION
        SELECT k.dashboard, k.site, p."id" FROM counterparts k
        JOIN "ProductionScheduleSessakuPieceSet" s ON s."csvDashboardId" = k.dashboard
          AND (s."fseiban", s."fhincd", s."fsigencd", s."fkojun", s."productNo") =
              (k.key[1], k.key[2], k.key[3], k.key[4], k.key[5])
        JOIN "ProductionScheduleSessakuPiece" p ON p."pieceSetId" = s."id"
    ), piece_items AS (
        SELECT p.dashboard, p.site, 'piece:' || p."id" AS item FROM all_pieces p
        UNION
        SELECT p.dashboard, p.site, 'pieceops:' || p."id" || ':' || s."fromOpNo"
        FROM all_pieces p JOIN "ProductionScheduleSessakuPieceOpSplit" s ON s."pieceId" = p."id"
        UNION
        SELECT c.dashboard, c.site, 'pieceops:' || c.piece_id || ':' || c.range_no FROM changes c WHERE c.kind = 'split'
    ), changed_resources AS MATERIALIZED (
        SELECT c.dashboard, c.site, planning_board_lane_resource_cd(c.resource) AS resource, c.part, c.kind
        FROM changes c WHERE c.resource IS NOT NULL
        UNION
        SELECT c.dashboard, member."siteKey", planning_board_lane_resource_cd(member."resourceCd"), c.part, c.kind
        FROM changes c
        LEFT JOIN "ProductionScheduleSameModelResourceMember" own
          ON own."siteKey" = c.site AND own."resourceCd" = c.resource
        JOIN "ProductionScheduleSameModelResourceMember" member
          ON member."siteKey" = c.site AND member."groupId" = coalesce(c.group_id, own."groupId")
        WHERE c.kind IN ('minutes', 'op_minutes', 'group', 'member')
    ), range_pieces AS MATERIALIZED (
        -- A definition can change the boundaries of every range on this piece.
        -- Match both source columns, then resolve its actual site-specific placements.
        SELECT DISTINCT s."csvDashboardId" AS dashboard, r.site, p."id",
            ARRAY[s."fseiban", s."fhincd", s."fsigencd", s."fkojun", s."productNo"] AS key
        FROM changed_resources r
        JOIN "ProductionScheduleSessakuPieceOpSplit" split
          ON r.resource = planning_board_lane_resource_cd(split."sourceResourceCd")
          OR (split."leadingSourceResourceCd" IS NOT NULL
              AND r.resource = planning_board_lane_resource_cd(split."leadingSourceResourceCd"))
        JOIN "ProductionScheduleSessakuPiece" p ON p."id" = split."pieceId"
        JOIN "ProductionScheduleSessakuPieceSet" s ON s."id" = p."pieceSetId"
          AND (r.dashboard IS NULL OR s."csvDashboardId" = r.dashboard)
          AND (r.part IS NULL OR planning_board_lane_trim(s."fhincd") = planning_board_lane_trim(r.part))
        WHERE r.kind IN ('minutes', 'op_minutes', 'group', 'member')
    ), range_items AS (
        SELECT p.dashboard, p.site, p.key, 'piece:' || p."id" AS item FROM range_pieces p
        UNION
        SELECT p.dashboard, p.site, p.key, 'pieceops:' || p."id" || ':' || split."fromOpNo"
        FROM range_pieces p JOIN "ProductionScheduleSessakuPieceOpSplit" split ON split."pieceId" = p."id"
    )
    SELECT c.dashboard, c.site, NULL::text FROM changes c
    WHERE c.kind = 'scope' OR (c.kind = 'category' AND c.site IS NOT NULL)
    UNION
    SELECT c.dashboard, lane."siteKey", NULL FROM changes c
    JOIN "ProductionScheduleGrindingPlanningBoardLaneVersion" lane ON lane."csvDashboardId" = c.dashboard
    WHERE c.kind = 'category' AND c.site IS NULL AND lane."siteKey" <> '' AND NOT EXISTS (
        SELECT 1 FROM "ProductionScheduleResourceCategoryConfig" local_config
        WHERE local_config."csvDashboardId" = c.dashboard AND local_config."location" = lane."siteKey"
    )
    UNION
    SELECT r.dashboard, r.site, r.resource FROM changed_resources r
    UNION
    SELECT p.dashboard, p.site, planning_board_lane_resource_cd(p.key[3]) FROM all_parents p
    UNION
    SELECT p.dashboard, p.site, planning_board_lane_resource_cd(m."fkoteicd")
    FROM machine_keys p JOIN "ProductionScheduleMissingStandardHoursProcess" m
      ON m."csvDashboardId" = p.dashboard AND m."fsezono" = planning_board_lane_trim(p.key[5])
    UNION
    SELECT p.dashboard, o."siteKey", planning_board_lane_resource_cd(o."overrideResourceCd")
    FROM all_parents p JOIN "ProductionScheduleGrindingPlanningBoardOverride" o
      ON o."csvDashboardId" = p.dashboard AND (p.site IS NULL OR o."siteKey" = p.site)
     AND o."itemKey" IN (planning_board_lane_row_item(p.key), planning_board_lane_row_item(p.key[1:4]))
    WHERE o."overrideResourceCd" IS NOT NULL
    UNION
    SELECT p.dashboard, o."siteKey", planning_board_lane_resource_cd(o."overrideResourceCd")
    FROM piece_items p JOIN "ProductionScheduleGrindingPlanningBoardOverride" o
      ON o."csvDashboardId" = p.dashboard AND (p.site IS NULL OR o."siteKey" = p.site) AND o."itemKey" = p.item
    WHERE o."overrideResourceCd" IS NOT NULL
    UNION
    SELECT c.dashboard, o."siteKey", planning_board_lane_resource_cd(o."overrideResourceCd")
    FROM changes c JOIN "ProductionScheduleGrindingPlanningBoardOverride" o
      ON o."csvDashboardId" = c.dashboard AND split_part(o."itemKey", ':', 2) = c.piece_id
     AND split_part(o."itemKey", ':', 1) IN ('piece', 'pieceops')
    WHERE c.kind = 'piece' AND o."overrideResourceCd" IS NOT NULL
    UNION
    SELECT i.dashboard, t.site, t.resource FROM range_items i
    CROSS JOIN LATERAL resolve_planning_board_lane_item(i.dashboard, i.site, i.item,
        planning_board_lane_row_item(i.key), i.key[3], 'Minutes') t;
$$;

CREATE OR REPLACE FUNCTION queue_planning_board_csv_row_change()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    production_dashboard CONSTANT text := '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01';
    supplement_dashboard CONSTANT text := '8f0b8d6e-4b77-4e7e-8d9a-6c8b2f5d1a31';
    changed_query text;
    changes jsonb;
    supplements jsonb;
BEGIN
    IF current_setting('planning_board.lane_changes', true) = 'all'
        OR current_setting('planning_board.lane_targets', true) = 'all' THEN
        RETURN NULL;
    END IF;
    IF EXISTS (
        SELECT 1 FROM jsonb_to_recordset(nullif(current_setting('planning_board.lane_a3', true), '')::jsonb)
            t(dashboard text, site text, kind text)
        WHERE t.kind = 'scope' AND t.site IS NULL AND (t.dashboard IS NULL OR t.dashboard = production_dashboard)
    ) THEN
        RETURN NULL;
    END IF;
    IF TG_OP = 'TRUNCATE' THEN
        PERFORM queue_planning_board_lane_changes('[{"all_lanes":true}]');
        RETURN NULL;
    END IF;

    -- Compare typed fields before extracting keys. Audit-only refreshes
    -- cannot change the winner, whose tie-breakers are createdAt and id.
    CASE TG_OP
        WHEN 'UPDATE' THEN changed_query := $changed$
            SELECT c.data
            FROM (SELECT * FROM old_rows WHERE "csvDashboardId" = $1) o
            FULL JOIN (SELECT * FROM new_rows WHERE "csvDashboardId" = $1) n USING ("id")
            CROSS JOIN LATERAL (VALUES (o."rowData"), (n."rowData")) c(data)
            WHERE (o."id", o."csvDashboardId", o."rowData", o."dataHash",
                   o."createdAt", o."supersededAt", o."supersededReason")
                  IS DISTINCT FROM
                  (n."id", n."csvDashboardId", n."rowData", n."dataHash",
                   n."createdAt", n."supersededAt", n."supersededReason")
              AND c.data IS NOT NULL
        $changed$;
        WHEN 'INSERT' THEN changed_query := 'SELECT "rowData" FROM new_rows WHERE "csvDashboardId" = $1';
        WHEN 'DELETE' THEN changed_query := 'SELECT "rowData" FROM old_rows WHERE "csvDashboardId" = $1';
    END CASE;
    EXECUTE format($query$
        SELECT jsonb_agg(jsonb_build_object('key', key, 'order_part', true))
        FROM (
            SELECT DISTINCT planning_board_lane_csv_key(c.data) AS key FROM (%s) c(data) LIMIT 21
        ) production_keys
    $query$, changed_query) INTO changes USING production_dashboard;
    PERFORM queue_planning_board_lane_changes(changes);
    IF current_setting('planning_board.lane_changes', true) IS DISTINCT FROM 'all' THEN
        EXECUTE format($query$
            SELECT jsonb_agg(DISTINCT jsonb_build_object('dashboard', $2, 'kind', 'supplement',
                'resource', planning_board_lane_resource_cd(m."fkoteicd")))
            FROM (%s) c(data) JOIN "ProductionScheduleMissingStandardHoursProcess" m
              ON (m."csvDashboardId", m."fsezono", m."fkojun", m."fkoteicd") =
                 ($2, c.data->>'ProductNo', coalesce(c.data->>'FKOJUN', ''), coalesce(c.data->>'FSIGENCD', ''))
            WHERE coalesce(c.data->>'FSEIBAN', '') = '' AND coalesce(c.data->>'FHINCD', '') = ''
        $query$, changed_query) INTO supplements USING supplement_dashboard, production_dashboard;
        PERFORM queue_planning_board_lane_a3(supplements);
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
    a3_targets jsonb := nullif(current_setting('planning_board.lane_a3', true), '')::jsonb;
    a3_details jsonb;
    board_targets jsonb := CASE WHEN lane_targets = 'all' THEN '[{"all_lanes":true}]'::jsonb ELSE lane_targets::jsonb END;
BEGIN
    DELETE FROM "PlanningBoardLaneChange" WHERE "id" = NEW."id";
    PERFORM set_config('planning_board.lane_changes', '', true);
    PERFORM set_config('planning_board.lane_targets', '', true);
    PERFORM set_config('planning_board.lane_a3', '', true);

    -- Scope-only requests need no dependency lookup at commit. A2's production
    -- fallback also covers detailed A3 requests in that same dashboard.
    SELECT jsonb_agg(entry) INTO a3_details
    FROM jsonb_array_elements(a3_targets) AS batch(entry)
    WHERE entry->>'kind' <> 'scope' AND lane_targets IS DISTINCT FROM 'all'
      AND NOT (queued IS NOT DISTINCT FROM 'all' AND entry->>'dashboard' IS NOT DISTINCT FROM production_dashboard);

    -- Lock registration gates in dashboard order before locking any lane rows.
    -- At READ COMMITTED the following dependency probes use a fresh snapshot.
    PERFORM 1
    FROM "ProductionScheduleGrindingPlanningBoardLaneVersion" gate
    WHERE gate."siteKey" = '' AND gate."resourceCd" = ''
      AND ((queued IS NOT NULL AND gate."csvDashboardId" = production_dashboard) OR EXISTS (
          SELECT 1 FROM jsonb_to_recordset(board_targets) t(dashboard text)
          WHERE t.dashboard IS NULL OR t.dashboard = gate."csvDashboardId"
      ) OR EXISTS (
          SELECT 1 FROM jsonb_to_recordset(a3_targets) t(dashboard text)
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
    ), order_rows AS MATERIALIZED (
        -- Completion and presence also feed the progress counts shown on bars
        -- for other operations of the same part/order. This includes all winner
        -- candidates, including raw ProductNo variants in the same partition.
        SELECT planning_board_lane_csv_key(src."rowData") AS key
        FROM orders o JOIN "CsvDashboardRow" src ON src."csvDashboardId" = production_dashboard
          AND planning_board_lane_trim(src."rowData"->>'FSEIBAN') = o.seiban
          AND (planning_board_lane_trim(src."rowData"->>'FHINCD') = o.part OR (o.part = '' AND src."rowData"->>'FHINCD' IS NULL))
          AND planning_board_lane_trim(coalesce(src."rowData"->>'ProductNo', '')) = o.product
    ), parents AS MATERIALIZED (
        SELECT site, location, key, piece_set_id FROM seeds
        UNION
        SELECT NULL, NULL, key, NULL FROM order_rows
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
    ), pair_seeds AS (
        SELECT production_dashboard AS dashboard, scope.site, p.key
        FROM seeds p CROSS JOIN LATERAL (VALUES (p.site), (coalesce(p.location, p.site))) scope(site)
        WHERE p.order_part AND p.key IS NOT NULL AND lane_targets IS DISTINCT FROM 'all'
        UNION
        -- Completion and presence can also change the arrival state of a later operation.
        SELECT production_dashboard, NULL, key FROM order_rows WHERE lane_targets IS DISTINCT FROM 'all'
        UNION
        SELECT b.dashboard, b.site, planning_board_lane_decode_row_key(b.parent_item)
        FROM board_entries b WHERE b.kind IN ('Arrival', 'FirstProcessArrival')
            AND b.parent_item IS NOT NULL
            AND NOT (queued IS NOT DISTINCT FROM 'all' AND b.dashboard IS NOT DISTINCT FROM production_dashboard)
    ), pair_requests AS (
        SELECT jsonb_agg(to_jsonb(s)) AS seeds
        FROM pair_seeds s WHERE s.key IS NOT NULL AND EXISTS (
            SELECT 1 FROM "ProductionScheduleGrindingPlanningBoardPair" pair
            WHERE pair."csvDashboardId" = s.dashboard AND (s.site IS NULL OR pair."siteKey" = s.site)
              AND planning_board_lane_trim(s.key[2]) IN (pair."firstPartCode", pair."secondPartCode")
        )
    ), a3_inputs AS MATERIALIZED (
        SELECT a3_details AS details, p.seeds AS pair_seeds
        FROM pair_requests p WHERE a3_details IS NOT NULL OR p.seeds IS NOT NULL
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
        UNION ALL
        SELECT t.dashboard, t.site, NULL, NULL
        FROM jsonb_to_recordset(a3_targets) t(dashboard text, site text, kind text) WHERE t.kind = 'scope'
        UNION ALL
        SELECT t.dashboard, t.site, NULL, t.resource
        FROM a3_inputs i CROSS JOIN LATERAL resolve_planning_board_lane_a3(i.details, i.pair_seeds) t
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

CREATE OR REPLACE FUNCTION pg_temp.install_planning_board_lane_a3_triggers(source_table text, kind text)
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
    LOOP
        EXECUTE format('CREATE OR REPLACE TRIGGER %I AFTER %s ON %I %s FOR EACH STATEMENT EXECUTE FUNCTION public.queue_planning_board_lane_a3_source(%L)',
            CASE WHEN kind IN ('set', 'history') AND event.name = 'UPDATE'
                 THEN 'planning_board_lane_a2_update' ELSE 'planning_board_lane_a3_' || lower(event.name) END,
            event.name, source_table, event.transition, kind);
    END LOOP;
END;
$$;
COMMIT;

-- Each source table's triggers are installed atomically. Retrying a lock failure
-- can reuse the committed functions, index and trigger definitions.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a3_triggers('ProductionScheduleSessakuPieceSet', 'set');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a3_triggers('ProductionScheduleSessakuPiece', 'piece');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a3_triggers('ProductionScheduleSessakuPieceOpCompletion', 'op');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a3_triggers('ProductionScheduleSessakuPieceOpSplit', 'split');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a3_triggers('ProductionScheduleSessakuPieceHistory', 'history');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a3_triggers('ProductionSchedulePartProcessingType', 'part');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a3_triggers('ProductionScheduleGrindingPlanningBoardPair', 'pair');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a3_triggers('ProductionScheduleSameModelResourceGroup', 'group');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a3_triggers('ProductionScheduleSameModelResourceMember', 'member');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a3_triggers('ProductionScheduleGrindingPlanningBoardResourceMinutesSource', 'minutes');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a3_triggers('ProductionScheduleGrindingPlanningBoardResourcePartMinutes', 'minutes');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a3_triggers('ProductionScheduleGrindingPlanningBoardResourcePartOpMinutes', 'op_minutes');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a3_triggers('ProductionScheduleGrindingPlanningBoardResourceCapacity', 'capacity');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a3_triggers('ProductionScheduleResourceCategoryConfig', 'category');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a3_triggers('ProductionScheduleResourceMaster', 'master');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a3_triggers('ProductionScheduleMissingStandardHoursProcess', 'missing');
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
SELECT pg_temp.install_planning_board_lane_a3_triggers('ProductionScheduleSeibanMachineNameSupplement', 'machine');
COMMIT;

-- Refresh the A1 candidates and include lanes from evidence added since A1.
-- Serialize with flushes before inserting any lane keys.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '120s';
CREATE TEMP TABLE planning_board_lane_a3_candidates ON COMMIT DROP AS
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
    UNION SELECT "csvDashboardId", "siteKey" FROM "ProductionScheduleGrindingPlanningBoardLaneVersion" WHERE "siteKey" <> ''
    UNION SELECT "csvDashboardId", "siteKey" FROM "ProductionScheduleGrindingPlanningBoardPair"
    UNION SELECT "csvDashboardId", "siteKey" FROM "ProductionScheduleGrindingPlanningBoardResourceCapacity"
    UNION SELECT "csvDashboardId", "siteKey" FROM "ProductionScheduleGrindingPlanningBoardResourceMinutesSource"
    UNION SELECT "csvDashboardId", "siteKey" FROM "ProductionScheduleGrindingPlanningBoardResourcePartMinutes"
    UNION SELECT "csvDashboardId", "location" FROM "ProductionScheduleResourceCategoryConfig" WHERE "location" <> 'shared'
    UNION SELECT d."id", g."siteKey" FROM "ProductionScheduleSameModelResourceGroup" g
          JOIN "CsvDashboard" d ON d."id" = '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01'
), dashboards AS (
    SELECT "id" AS "csvDashboardId" FROM "CsvDashboard" WHERE "id" = '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01'
    UNION SELECT s."csvDashboardId" FROM recorded_sites s JOIN "CsvDashboard" d ON d."id" = s."csvDashboardId"
    UNION SELECT "csvDashboardId" FROM "ProductionScheduleSessakuPieceSet"
    UNION SELECT "csvDashboardId" FROM mounted_resources
), sites AS (
    SELECT d."csvDashboardId", s."key" AS "siteKey" FROM dashboards d CROSS JOIN "Site" s
    UNION SELECT s."csvDashboardId", s."siteKey" FROM recorded_sites s JOIN dashboards d USING ("csvDashboardId")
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
    UNION SELECT "csvDashboardId", planning_board_lane_resource_cd("fkoteicd") FROM "ProductionScheduleMissingStandardHoursProcess"
    UNION SELECT "csvDashboardId", planning_board_lane_resource_cd("loadResourceCdFromFkojunstResourceSwap")
          FROM "ProductionScheduleExternalCompletion" WHERE "loadResourceCdFromFkojunstResourceSwap" IS NOT NULL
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
SELECT k."csvDashboardId", k."siteKey", k."resourceCd" FROM keys k
JOIN "CsvDashboard" d ON d."id" = k."csvDashboardId" WHERE k."siteKey" <> '';

INSERT INTO "ProductionScheduleGrindingPlanningBoardLaneVersion" ("csvDashboardId", "siteKey", "resourceCd")
SELECT "id", '', '' FROM "CsvDashboard" ORDER BY "id"
ON CONFLICT DO NOTHING;

SELECT 1 FROM "ProductionScheduleGrindingPlanningBoardLaneVersion"
WHERE "siteKey" = '' AND "resourceCd" = ''
ORDER BY "csvDashboardId" FOR NO KEY UPDATE;

INSERT INTO "ProductionScheduleGrindingPlanningBoardLaneVersion" ("csvDashboardId", "siteKey", "resourceCd")
SELECT "csvDashboardId", "siteKey", "resourceCd" FROM planning_board_lane_a3_candidates
ORDER BY "csvDashboardId", "siteKey", "resourceCd"
ON CONFLICT DO NOTHING;
COMMIT;
