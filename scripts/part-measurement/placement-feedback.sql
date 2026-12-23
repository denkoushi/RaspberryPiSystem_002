-- Cohort by first opening in Japan. All later revisions contribute to the current result.
WITH opened AS (
  SELECT "runId", "processGroup", min("createdAt") AS opened_at
  FROM "PartMeasurementDrawingPlacementFeedback"
  WHERE action = 'OPENED'
  GROUP BY 1,2
), history AS (
  SELECT f.*, t.fhincd, t."resourceCd", t.version, t."isActive",
         t."processGroup" AS current_process, t."visualTemplateId" AS current_visual
  FROM "PartMeasurementDrawingPlacementFeedback" f
  LEFT JOIN "PartMeasurementTemplate" t ON t.id = f."templateId"
), interactions AS (
  SELECT "runId", "processGroup", "proposalId", bool_or(action = 'SHOWN') AS shown,
         max("createdAt") FILTER (WHERE action = 'REJECTED') AS rejected_at,
         max("createdAt") FILTER (WHERE action = 'DISCARDED_BEFORE_SAVE') AS discarded_at
  FROM history WHERE "proposalId" IS NOT NULL
  GROUP BY 1,2,3
), resource_points AS (
  SELECT DISTINCT ON ("runId","processGroup","proposalId",fhincd,"resourceCd","pointKey") *
  FROM history
  WHERE "proposalId" IS NOT NULL AND action IN ('SAVED','REMOVED')
  ORDER BY "runId","processGroup","proposalId",fhincd,"resourceCd","pointKey",version DESC
), outcome AS (
  -- A surviving group member takes precedence. Inactive without REMOVED is a tracking gap.
  SELECT DISTINCT ON ("runId","processGroup","proposalId") *
  FROM resource_points
  ORDER BY "runId","processGroup","proposalId",
    (action = 'SAVED' AND "isActive") DESC, (action = 'SAVED') DESC, "createdAt" DESC, id
), manual AS (
  SELECT DISTINCT ON ("runId","processGroup","pointKey") *
  FROM history WHERE action = 'SAVED' AND "proposalId" IS NULL
  ORDER BY "runId","processGroup","pointKey","createdAt",id
), results AS (
  SELECT a."runId", a."processGroup", a."proposalId", p.dimension->>'kind' AS kind,
         a.shown, s."pointKey", s."templateId", s."itemId",
         CASE
           WHEN s.action = 'SAVED' AND (NOT s."isActive" OR s.current_process <> a."processGroup"
             OR s.current_visual IS DISTINCT FROM p."visualTemplateId") THEN 'unknown'
           WHEN s.action = 'SAVED' AND i."markerXRatio" = p."markerXRatio"
             AND i."markerYRatio" = p."markerYRatio" THEN 'unchanged'
           WHEN s.action = 'SAVED' THEN 'moved'
           WHEN a.rejected_at IS NOT NULL AND (s.id IS NULL OR a.rejected_at > s."createdAt") THEN 'rejected'
           WHEN s.action = 'REMOVED' THEN 'removed'
           WHEN a.discarded_at IS NOT NULL THEN 'discarded'
           ELSE 'untouched'
         END AS result
  FROM interactions a
  JOIN "PartMeasurementDrawingPlacementProposal" p ON p.id = a."proposalId"
  LEFT JOIN outcome s ON s."proposalId" = a."proposalId" AND s."processGroup" = a."processGroup" AND s."runId" = a."runId"
  LEFT JOIN "PartMeasurementTemplateItem" i ON i.id = s."itemId"
  UNION ALL
  SELECT m."runId", m."processGroup", NULL,
         CASE WHEN i."measurementLabel" IN ('外寸','ピッチ','深さ','はめあい','幾何公差')
              THEN i."measurementLabel" ELSE '不明' END,
         false, m."pointKey", m."templateId", m."itemId", 'added'
  FROM manual m JOIN "PartMeasurementTemplateItem" i ON i.id = m."itemId"
)
SELECT date_trunc('month', o.opened_at + interval '9 hours')::date AS month,
       o."processGroup", r."placementVersion", coalesce(b.kind, '不明') AS kind,
       count(DISTINCT r."visualTemplateId") AS drawings, count(*) FILTER (WHERE b.shown) AS shown,
       count(*) FILTER (WHERE result = 'unchanged') AS unchanged,
       count(*) FILTER (WHERE result = 'moved') AS moved,
       count(*) FILTER (WHERE result = 'rejected') AS rejected,
       count(*) FILTER (WHERE result = 'removed') AS removed,
       count(*) FILTER (WHERE result = 'untouched') AS untouched,
       count(*) FILTER (WHERE result = 'discarded') AS discarded,
       count(*) FILTER (WHERE result = 'added') AS added,
       count(*) FILTER (WHERE result = 'unknown') AS unknown,
       jsonb_agg(jsonb_build_object(
         'visualTemplateId',r."visualTemplateId",'runId',r.id,'proposalId',b."proposalId",
         'pointKey',b."pointKey",'templateId',b."templateId",'itemId',b."itemId",
         'shown',b.shown,'result',b.result,'reason',p.dimension->>'reason',
         'proposalX',p."markerXRatio",'proposalY',p."markerYRatio",
         'savedX',i."markerXRatio",'savedY',i."markerYRatio",
         'proposalLabel',p."measurementLabel",'savedLabel',i."measurementLabel",
         'proposalValue',p."nominalValue",'savedValue',i."nominalValue"
       ) ORDER BY r.id,b."proposalId",b."pointKey") AS details
FROM opened o
JOIN "PartMeasurementDrawingPlacementRun" r ON r.id = o."runId"
LEFT JOIN results b ON b."runId" = o."runId" AND b."processGroup" = o."processGroup"
LEFT JOIN "PartMeasurementDrawingPlacementProposal" p ON p.id = b."proposalId"
LEFT JOIN "PartMeasurementTemplateItem" i ON i.id = b."itemId"
GROUP BY 1,2,3,4 ORDER BY 1,2,3,4;
