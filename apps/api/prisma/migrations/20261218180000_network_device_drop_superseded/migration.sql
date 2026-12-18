-- 古い列は次の PR で消す。ここでは前の版の API が読まない行と、行の削除を止める外部キーだけを外す。
ALTER TABLE "ClientInventory" DROP CONSTRAINT "ClientInventory_bssid_fkey";

-- 印の付いた行は前の版の一覧と週次台帳に出ない。付け替え後に手入力か電波の割り当てが残った行があれば、
-- 消して失わないよう移行を止める(人が中身を新しい機械へ移してから流し直す)。
DO $$
DECLARE
  kept text;
BEGIN
  SELECT string_agg(d."id", ', ') INTO kept
  FROM "NetworkDevice" d
  WHERE d."supersededAt" IS NOT NULL
    AND (btrim(concat(d."role", d."maker", d."model", d."spec")) <> ''
      OR EXISTS (SELECT 1 FROM "NetworkRadio" r WHERE r."deviceId" = d."id"));
  IF kept IS NOT NULL THEN
    RAISE EXCEPTION '付け替え済みの機器に手入力か電波が残っています: %', kept;
  END IF;
END $$;

DELETE FROM "NetworkDevice" WHERE "supersededAt" IS NOT NULL;
