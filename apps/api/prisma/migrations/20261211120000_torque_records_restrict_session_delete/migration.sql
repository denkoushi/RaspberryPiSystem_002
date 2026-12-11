-- トルク記録と締付条件確認は品質記録。作業セッションを消しても黙って一緒に消えないよう、
-- 外部キーを ON DELETE CASCADE から ON DELETE RESTRICT に付け替える。
-- アプリは作業セッションを削除しない(取り消しは status=CANCELLED)ので、動きは変わらない。
ALTER TABLE "AssemblyTorqueRecord"
  DROP CONSTRAINT "AssemblyTorqueRecord_sessionId_fkey",
  ADD CONSTRAINT "AssemblyTorqueRecord_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "AssemblyWorkSession"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AssemblyTorqueWrenchConfirmation"
  DROP CONSTRAINT "AssemblyTorqueWrenchConfirmation_sessionId_fkey",
  ADD CONSTRAINT "AssemblyTorqueWrenchConfirmation_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "AssemblyWorkSession"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
