-- 一覧の変化の確かめ(leaderboard-shell-snapshot-generation.ts)の MAX("updatedAt") が全件読みになっていたため(KB-459)。
CREATE INDEX "PSExternalCompletion_idx_dashboard_updated" ON "ProductionScheduleExternalCompletion"("csvDashboardId", "updatedAt");

CREATE INDEX "PSFkojunstMailStatus_idx_dashboard_updated" ON "ProductionScheduleFkojunstMailStatus"("csvDashboardId", "updatedAt");

CREATE INDEX "ProductionScheduleOrderSupplement_idx_dashboard_updated" ON "ProductionScheduleOrderSupplement"("csvDashboardId", "updatedAt");
