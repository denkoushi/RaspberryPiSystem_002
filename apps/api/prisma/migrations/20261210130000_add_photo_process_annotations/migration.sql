BEGIN;

CREATE TABLE "ProcessBadge" (
    "id" TEXT PRIMARY KEY,
    "name" VARCHAR(80) NOT NULL,
    "color" VARCHAR(7) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL,
    "owner" TEXT NOT NULL DEFAULT 'core'
);
CREATE INDEX "ProcessBadge_sortOrder_id_idx" ON "ProcessBadge"("sortOrder", "id");

CREATE TABLE "BadgeField" (
    "id" TEXT PRIMARY KEY,
    "badgeId" TEXT NOT NULL REFERENCES "ProcessBadge"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "name" TEXT NOT NULL,
    "unit" TEXT NOT NULL DEFAULT '',
    "valueType" TEXT NOT NULL DEFAULT 'TEXT',
    "sortOrder" INTEGER NOT NULL,
    "retired" BOOLEAN NOT NULL DEFAULT false,
    "definitionVersion" INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX "BadgeField_badgeId_sortOrder_idx" ON "BadgeField"("badgeId", "sortOrder");

CREATE TABLE "PhotoProcessAnnotation" (
    "id" TEXT PRIMARY KEY,
    "sha256" VARCHAR(64) NOT NULL,
    "shootingTarget" VARCHAR(200) NOT NULL,
    "crossPartKey" TEXT
);
CREATE UNIQUE INDEX "PhotoProcessAnnotation_sha256_shootingTarget_key"
    ON "PhotoProcessAnnotation"("sha256", "shootingTarget");

CREATE TABLE "PhotoProcessAnnotationSource" (
    "id" TEXT PRIMARY KEY,
    "annotationId" TEXT NOT NULL,
    "partNumber" VARCHAR(200) NOT NULL,
    "rowId" TEXT NOT NULL,
    "publishedVersionId" TEXT NOT NULL,
    "step" BIGINT NOT NULL,
    "assetId" TEXT NOT NULL,
    "mimeType" VARCHAR(64) NOT NULL,
    "memo" TEXT NOT NULL,
    CONSTRAINT "PhotoProcessAnnotationSource_annotationId_fkey"
        FOREIGN KEY ("annotationId") REFERENCES "PhotoProcessAnnotation"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PhotoProcessAnnotationSource_location_key"
    ON "PhotoProcessAnnotationSource"("annotationId", "rowId", "publishedVersionId", "step", "assetId");
CREATE INDEX "PhotoProcessAnnotationSource_partNumber_idx" ON "PhotoProcessAnnotationSource"("partNumber");
CREATE INDEX "PhotoProcessAnnotationSource_assetId_idx" ON "PhotoProcessAnnotationSource"("assetId");

CREATE TABLE "PhotoProcessConfirmation" (
    "id" SERIAL PRIMARY KEY,
    "annotationId" TEXT NOT NULL REFERENCES "PhotoProcessAnnotation"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "sourceId" TEXT NOT NULL REFERENCES "PhotoProcessAnnotationSource"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "badgeId" TEXT NOT NULL REFERENCES "ProcessBadge"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "values" JSONB NOT NULL,
    "text" TEXT NOT NULL,
    "clientDeviceId" TEXT NOT NULL,
    "employeeId" TEXT,
    "confirmedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "elapsedSeconds" INTEGER NOT NULL
);
CREATE INDEX "PhotoProcessConfirmation_annotationId_id_idx" ON "PhotoProcessConfirmation"("annotationId", "id");

INSERT INTO "ProcessBadge" ("id", "name", "color", "sortOrder") VALUES
    ('b1', '段取', '#8ecae6', 1), ('b2', '切削', '#ffb703', 2), ('b3', '研削', '#fb8500', 3),
    ('b4', 'バリ取り', '#90be6d', 4), ('b5', '運搬', '#a3b18a', 5), ('b6', 'マスキング', '#cdb4db', 6),
    ('b7', '塗装', '#f28482', 7), ('b8', '防錆', '#e9c46a', 8), ('b9', '組立', '#c77dff', 9),
    ('b10', '検査', '#4cc9f0', 10), ('b11', '保管', '#bde0fe', 11);

INSERT INTO "BadgeField" ("id", "badgeId", "name", "unit", "sortOrder") VALUES
    ('b1-f1', 'b1', '取付け具', '', 1), ('b1-f2', 'b1', '基準面', '', 2),
    ('b1-f3', 'b1', '振れ', 'mm', 3), ('b1-f4', 'b1', '締付トルク', 'N·m', 4),
    ('b2-f1', 'b2', '工具', '', 1), ('b2-f2', 'b2', '回転数', 'min⁻¹', 2),
    ('b2-f3', 'b2', '送り', 'mm/min', 3), ('b2-f4', 'b2', '切込み', 'mm', 4),
    ('b3-f1', 'b3', '砥石', '', 1), ('b3-f2', 'b3', '切込み', 'mm', 2),
    ('b3-f3', 'b3', '送り', 'mm/min', 3), ('b3-f4', 'b3', '仕上げ寸法', 'mm', 4), ('b3-f5', 'b3', '公差', '±mm', 5),
    ('b4-f1', 'b4', '道具', '', 1), ('b4-f2', 'b4', '面取り', 'mm', 2), ('b4-f3', 'b4', '箇所数', 'か所', 3),
    ('b5-f1', 'b5', '運搬具', '', 1), ('b5-f2', 'b5', '重さ', 'kg', 2), ('b5-f3', 'b5', '段数', '段', 3),
    ('b6-f1', 'b6', '材料', '', 1), ('b6-f2', 'b6', '範囲', 'mm', 2), ('b6-f3', 'b6', '箇所数', 'か所', 3),
    ('b7-f1', 'b7', '塗料', '', 1), ('b7-f2', 'b7', '膜厚', 'μm', 2), ('b7-f3', 'b7', '乾燥時間', '分', 3),
    ('b8-f1', 'b8', '防錆剤', '', 1), ('b8-f2', 'b8', '塗布量', 'g', 2), ('b8-f3', 'b8', '有効期間', '日', 3),
    ('b9-f1', 'b9', 'ねじ径', '', 1), ('b9-f2', 'b9', '締付トルク', 'N·m', 2), ('b9-f3', 'b9', '締める順', '', 3),
    ('b10-f1', 'b10', '測定箇所', '', 1), ('b10-f2', 'b10', '規格値', 'mm', 2),
    ('b10-f3', 'b10', '公差', '±mm', 3), ('b10-f4', 'b10', '測定具', '', 4),
    ('b11-f1', 'b11', '場所', '', 1), ('b11-f2', 'b11', '温度', '℃', 2), ('b11-f3', 'b11', '期限', '日', 3);

COMMIT;
