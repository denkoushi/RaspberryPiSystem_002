-- 数値項目は公差の書き方によらず、測定値を千分台(小数3桁)まで保存できるようにする。
-- 図面から自動で作った項目は公差の桁(例: 525±0.8 なら1桁)で記録され、百分台の測定値が保存で断られていた。
UPDATE "PartMeasurementTemplateItem"
SET "decimalPlaces" = 3, "updatedAt" = CURRENT_TIMESTAMP
WHERE "valueKind" = 'NUMERIC' AND "decimalPlaces" < 3;

-- まだ採用されていない図面の提案も、採用時に同じ桁数で項目になるようにそろえる。
UPDATE "PartMeasurementDrawingPlacementProposal"
SET "decimalPlaces" = 3, "updatedAt" = CURRENT_TIMESTAMP
WHERE "valueKind" = 'NUMERIC' AND "decimalPlaces" < 3;
