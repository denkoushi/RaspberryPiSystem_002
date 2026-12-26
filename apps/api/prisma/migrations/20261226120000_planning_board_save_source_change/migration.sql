BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10min';

CREATE FUNCTION record_planning_save_source_change() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
DECLARE
    dashboard text := '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01';
    projection text;
    changed text;
    candidates text;
BEGIN
    CASE TG_ARGV[0]
        WHEN 'override' THEN projection := '%1$s."csvDashboardId", %1$s."itemKey"';
        WHEN 'piece' THEN projection := '$1, %1$s."pieceSetId"';
        WHEN 'op' THEN projection := '$1, %1$s."pieceId"';
    END CASE;
    IF TG_OP = 'UPDATE' THEN
        changed := format('SELECT DISTINCT v.key FROM old_rows o FULL JOIN new_rows n USING (id)
            CROSS JOIN LATERAL (VALUES (%s), (%s)) v(dashboard, key)
            WHERE v.dashboard = $1 AND o.* IS DISTINCT FROM n.*',
            format(projection, 'o'), format(projection, 'n'));
    ELSE
        changed := format('SELECT DISTINCT v.key FROM affected a
            CROSS JOIN LATERAL (VALUES (%s)) v(dashboard, key)
            WHERE v.dashboard = $1', format(projection, 'a'));
    END IF;

    IF TG_ARGV[0] = 'piece' THEN
        candidates := 'SELECT btrim(s.fseiban) FROM changed c
            JOIN "ProductionScheduleSessakuPieceSet" s ON s.id = c.key WHERE s."csvDashboardId" = $1';
    ELSE
        IF TG_ARGV[0] = 'override' THEN
            candidates := $sql$
                SELECT coalesce(btrim((planning_board_lane_decode_row_key(key))[1]), '')
                FROM changed WHERE key LIKE 'row:%'
                UNION ALL
                SELECT btrim(s.fseiban) FROM (
                    SELECT DISTINCT split_part(key, ':', 2) AS piece_id FROM changed
                    WHERE key LIKE 'piece%' AND key ~ '^(piece:[^:]+|pieceops:[^:]+:[1-9][0-9]*)$'
                ) c
            $sql$;
        ELSE
            candidates := 'SELECT btrim(s.fseiban) FROM changed c(piece_id)';
        END IF;
        candidates := candidates || ' JOIN "ProductionScheduleSessakuPiece" p ON p.id = c.piece_id
            JOIN "ProductionScheduleSessakuPieceSet" s ON s.id = p."pieceSetId" WHERE s."csvDashboardId" = $1';
    END IF;

    EXECUTE format($sql$
        WITH changed AS (%s), candidates(seiban) AS (%s)
        INSERT INTO "ProductionSchedulePlanningSourceChange" (source, fseiban)
        SELECT DISTINCT $2, seiban FROM candidates ON CONFLICT DO NOTHING
    $sql$, changed, candidates) USING dashboard, TG_TABLE_NAME::text;
    RETURN NULL;
END;
$$;

DO $$
DECLARE
    src record;
    event record;
    attempts int := 0;
BEGIN
    -- Saves lock these tables in different orders. Never wait while holding one of them, or a save could be the deadlock victim.
    LOOP
        BEGIN
            LOCK TABLE "ProductionScheduleGrindingPlanningBoardOverride", "ProductionScheduleSessakuPieceSet",
                "ProductionScheduleSessakuPiece", "ProductionScheduleSessakuPieceOpCompletion",
                "ProductionScheduleSessakuPieceOpSplit", "ProductionScheduleOrderAssignment" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
            EXIT;
        EXCEPTION WHEN lock_not_available THEN
            attempts := attempts + 1;
            IF attempts >= 300 THEN RAISE; END IF;
            PERFORM pg_sleep(1);
        END;
    END LOOP;
    FOR src IN SELECT * FROM (VALUES
        ('ProductionScheduleGrindingPlanningBoardOverride', 'override'),
        ('ProductionScheduleSessakuPieceSet', 'direct'),
        ('ProductionScheduleSessakuPiece', 'piece'),
        ('ProductionScheduleSessakuPieceOpCompletion', 'op'),
        ('ProductionScheduleSessakuPieceOpSplit', 'op'),
        ('ProductionScheduleOrderAssignment', 'row')
    ) AS sources(tbl, kind) LOOP
        FOR event IN SELECT * FROM (VALUES
            ('INSERT', 'REFERENCING NEW TABLE AS affected'),
            ('DELETE', 'REFERENCING OLD TABLE AS affected'),
            ('UPDATE', 'REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows')
        ) AS events(op, refs) LOOP
            EXECUTE format('CREATE TRIGGER %I AFTER %s ON %I %s FOR EACH STATEMENT EXECUTE FUNCTION %I(%L, ''id'')',
                'planning_source_' || lower(event.op), event.op, src.tbl, event.refs,
                CASE WHEN src.kind IN ('direct', 'row') THEN 'record_planning_source_change'
                     ELSE 'record_planning_save_source_change' END, src.kind);
        END LOOP;
    END LOOP;
END;
$$;

CREATE TRIGGER planning_source_truncate AFTER TRUNCATE ON "ProductionScheduleGrindingPlanningBoardOverride"
    FOR EACH STATEMENT EXECUTE FUNCTION record_planning_source_change('all');
CREATE TRIGGER planning_source_truncate AFTER TRUNCATE ON "ProductionScheduleSessakuPieceSet"
    FOR EACH STATEMENT EXECUTE FUNCTION record_planning_source_change('all');
CREATE TRIGGER planning_source_truncate AFTER TRUNCATE ON "ProductionScheduleSessakuPiece"
    FOR EACH STATEMENT EXECUTE FUNCTION record_planning_source_change('all');
CREATE TRIGGER planning_source_truncate AFTER TRUNCATE ON "ProductionScheduleSessakuPieceOpCompletion"
    FOR EACH STATEMENT EXECUTE FUNCTION record_planning_source_change('all');
CREATE TRIGGER planning_source_truncate AFTER TRUNCATE ON "ProductionScheduleSessakuPieceOpSplit"
    FOR EACH STATEMENT EXECUTE FUNCTION record_planning_source_change('all');
CREATE TRIGGER planning_source_truncate AFTER TRUNCATE ON "ProductionScheduleOrderAssignment"
    FOR EACH STATEMENT EXECUTE FUNCTION record_planning_source_change('all');
COMMIT;
