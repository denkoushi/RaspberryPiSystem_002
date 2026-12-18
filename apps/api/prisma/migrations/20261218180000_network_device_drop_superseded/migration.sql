-- 古い列は次の PR で消す。ここでは前の版の API が読まない行と、行の削除を止める外部キーだけを外す。
ALTER TABLE "ClientInventory" DROP CONSTRAINT "ClientInventory_bssid_fkey";

-- 印の付いた行は前の版の一覧と週次台帳に出ないので、手入力が残っていても全部消す。
-- 付いていた電波は外部キー(ON DELETE SET NULL)で未割当に戻り、画面の未割当の欄に出る。
DELETE FROM "NetworkDevice" WHERE "supersededAt" IS NOT NULL;
