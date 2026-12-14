-- 部品測定の値、組立のチェック記録・承認・やり直し記録、トルク機器の受信記録は品質記録。
-- 親の行を消しても黙って一緒に消えないよう、外部キーを ON DELETE CASCADE から ON DELETE RESTRICT に付け替える。
-- アプリは作業セッションとトルク記録を削除しない。部品測定の記録表を消すのは評価用テンプレートの片付けだけで、
-- そこは値を先に明示して消す。
ALTER TABLE "PartMeasurementResult"
  DROP CONSTRAINT "PartMeasurementResult_sheetId_fkey",
  ADD CONSTRAINT "PartMeasurementResult_sheetId_fkey"
    FOREIGN KEY ("sheetId") REFERENCES "PartMeasurementSheet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AssemblyTorqueAgentEvent"
  DROP CONSTRAINT "AssemblyTorqueAgentEvent_torqueRecordId_fkey",
  ADD CONSTRAINT "AssemblyTorqueAgentEvent_torqueRecordId_fkey"
    FOREIGN KEY ("torqueRecordId") REFERENCES "AssemblyTorqueRecord"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AssemblyCheckRecord"
  DROP CONSTRAINT "AssemblyCheckRecord_sessionId_fkey",
  ADD CONSTRAINT "AssemblyCheckRecord_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "AssemblyWorkSession"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AssemblyAreaRestartLog"
  DROP CONSTRAINT "AssemblyAreaRestartLog_sessionId_fkey",
  ADD CONSTRAINT "AssemblyAreaRestartLog_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "AssemblyWorkSession"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AssemblyWorkSessionApproval"
  DROP CONSTRAINT "AssemblyWorkSessionApproval_sessionId_fkey",
  ADD CONSTRAINT "AssemblyWorkSessionApproval_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "AssemblyWorkSession"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
