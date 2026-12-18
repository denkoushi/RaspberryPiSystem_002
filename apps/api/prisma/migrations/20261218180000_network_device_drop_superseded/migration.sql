-- 古い列は次の PR で消す。ここでは前の版の API が読まない行と、行の削除を止める外部キーだけを外す。
ALTER TABLE "ClientInventory" DROP CONSTRAINT "ClientInventory_bssid_fkey";

DELETE FROM "NetworkDevice" d
WHERE d."supersededAt" IS NOT NULL
  AND btrim(concat(d."role", d."maker", d."model", d."spec")) = ''
  AND NOT EXISTS (SELECT 1 FROM "NetworkRadio" r WHERE r."deviceId" = d."id");
