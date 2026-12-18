-- #3830 で電波(NetworkRadio)へ移した古い列を消す。#3833 の API はどれも読まず、Prisma の schema にも無い。
-- 写し残しがあれば、消して失わないよう移行を止める。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "NetworkDevice" d WHERE d."bssid" IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM "NetworkRadio" r WHERE r."bssid" = d."bssid"))
     OR EXISTS (SELECT 1 FROM "ClientInventory" i WHERE i."bssid" IS NOT NULL
             AND i."radioBssid" IS DISTINCT FROM i."bssid") THEN
    RAISE EXCEPTION '古い bssid の値が電波へ写されていない行があります';
  END IF;
END $$;

DROP INDEX "ClientInventory_bssid_idx";
ALTER TABLE "ClientInventory" DROP COLUMN "bssid";

DROP INDEX "NetworkDevice_bssid_key";
ALTER TABLE "NetworkDevice"
  DROP COLUMN "bssid",
  DROP COLUMN "ssid",
  DROP COLUMN "autoMaker",
  DROP COLUMN "autoModel",
  DROP COLUMN "autoSpec",
  DROP COLUMN "modelNumber",
  DROP COLUMN "deviceName",
  DROP COLUMN "lastSeenAt",
  DROP COLUMN "supersededAt";
