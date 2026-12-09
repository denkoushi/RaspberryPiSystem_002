-- 一覧の変化の確かめ(leaderboard-shell-snapshot-generation.ts)の MAX("updatedAt") が全件読みになっていたため(KB-459)。
-- 同期処理と複数表のロックの順が食い違わないよう、索引ごとにマイグレーションを分ける。
CREATE INDEX "ProductionScheduleOrderSupplement_idx_dashboard_updated" ON "ProductionScheduleOrderSupplement"("csvDashboardId", "updatedAt");
