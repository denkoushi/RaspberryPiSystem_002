-- Skip the lane queue work for UPDATE statements that change no compared
-- column of production or supplement rows. Queue results are unchanged: both
-- queue functions already ignore NULL. Rollback: re-run the function from
-- 20261208120000_planning_board_lane_version_a3.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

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

    -- Most imports rewrite rows with the same content. Both queue queries below
    -- would find nothing, so stop before building and running them.
    -- The transition tables exist only for UPDATE, so keep the query in its own IF.
    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1
            FROM old_rows o FULL JOIN new_rows n USING ("id")
            WHERE (o."csvDashboardId" IN (production_dashboard, supplement_dashboard)
                   OR n."csvDashboardId" IN (production_dashboard, supplement_dashboard))
              AND (o."id", o."csvDashboardId", o."rowData", o."dataHash",
                   o."createdAt", o."supersededAt", o."supersededReason")
                  IS DISTINCT FROM
                  (n."id", n."csvDashboardId", n."rowData", n."dataHash",
                   n."createdAt", n."supersededAt", n."supersededReason")
        ) THEN
            RETURN NULL;
        END IF;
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


COMMIT;
