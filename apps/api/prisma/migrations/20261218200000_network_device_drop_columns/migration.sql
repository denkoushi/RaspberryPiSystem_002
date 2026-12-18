-- #3830 で電波(NetworkRadio)へ移した古い列を消す。#3833 の API はどれも読まず、Prisma の schema にも無い。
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
