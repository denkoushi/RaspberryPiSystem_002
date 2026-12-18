ALTER TABLE "NetworkDevice" ADD COLUMN "supersededAt" TIMESTAMP(3);

CREATE TABLE "NetworkRadio" (
    "bssid" TEXT PRIMARY KEY,
    "ssid" TEXT,
    "autoMaker" TEXT,
    "autoModel" TEXT,
    "autoSpec" TEXT,
    "modelNumber" TEXT,
    "deviceName" TEXT,
    "frequency" INTEGER,
    "lastSeenAt" TIMESTAMP(3),
    "deviceId" TEXT REFERENCES "NetworkDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "NetworkRadio_deviceId_idx" ON "NetworkRadio"("deviceId");

INSERT INTO "NetworkRadio" ("bssid", "ssid", "autoMaker", "autoModel", "autoSpec",
                            "modelNumber", "deviceName", "lastSeenAt", "deviceId", "frequency")
SELECT d."bssid", d."ssid", d."autoMaker", d."autoModel", d."autoSpec",
       d."modelNumber", d."deviceName", d."lastSeenAt", d."id",
       (SELECT i."frequency" FROM "ClientInventory" i
        WHERE i."bssid" = d."bssid" AND i."frequency" IS NOT NULL
        ORDER BY i."receivedAt" DESC, i."clientId" LIMIT 1)
FROM "NetworkDevice" d WHERE d."bssid" IS NOT NULL;

ALTER TABLE "ClientInventory" ADD COLUMN "radioBssid" TEXT;
ALTER TABLE "ClientInventory" ADD CONSTRAINT "ClientInventory_radioBssid_fkey" FOREIGN KEY ("radioBssid")
    REFERENCES "NetworkRadio"("bssid") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "ClientInventory_radioBssid_idx" ON "ClientInventory"("radioBssid");
UPDATE "ClientInventory" SET "radioBssid" = "bssid"
WHERE "bssid" IN (SELECT "bssid" FROM "NetworkRadio");

-- 手入力のない電波は sameMachine に一致する役割付きの機械が1台のときだけ割り当てる。
WITH radios AS (
    SELECT d.*, decode(replace("bssid", ':', ''), 'hex') AS mac,
           regexp_replace("ssid", '[_-](5|2|2[.]4)G(?=(_EXT)?$)', '') AS base
    FROM "NetworkDevice" d WHERE "bssid" IS NOT NULL
), moved AS (
    UPDATE "NetworkRadio" r SET "deviceId" = (
        SELECT min(target."id") FROM radios target
        WHERE btrim(target."role") <> ''
          AND target.base = src.base AND src.base <> ''
          AND substring(target.mac FROM 2 FOR 4) = substring(src.mac FROM 2 FOR 4)
          AND abs(get_byte(target.mac, 5) - get_byte(src.mac, 5)) < 8
          AND abs(get_byte(target.mac, 0) - get_byte(src.mac, 0)) IN (0, 8)
        HAVING count(DISTINCT target."id") = 1
    )
    FROM radios src
    WHERE r."deviceId" = src."id"
      AND btrim(concat(src."role", src."maker", src."model", src."spec")) = ''
    RETURNING src."id"
)
UPDATE "NetworkDevice" SET "supersededAt" = CURRENT_TIMESTAMP
WHERE "id" IN (SELECT "id" FROM moved);
