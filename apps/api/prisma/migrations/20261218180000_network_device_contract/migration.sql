ALTER TABLE "ClientInventory" DROP CONSTRAINT "ClientInventory_bssid_fkey";

DROP INDEX "ClientInventory_bssid_idx";

DELETE FROM "NetworkDevice" WHERE "supersededAt" IS NOT NULL;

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
