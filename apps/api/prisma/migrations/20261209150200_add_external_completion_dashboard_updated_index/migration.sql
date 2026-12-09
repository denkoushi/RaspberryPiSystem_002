-- KB-459。20261209150000 の説明を参照。
CREATE INDEX "PSExternalCompletion_idx_dashboard_updated" ON "ProductionScheduleExternalCompletion"("csvDashboardId", "updatedAt");
