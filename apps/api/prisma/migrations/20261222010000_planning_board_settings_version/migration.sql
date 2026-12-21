CREATE TABLE "ProductionScheduleGrindingPlanningBoardSettingsVersion" (
    "csvDashboardId" TEXT NOT NULL,
    "siteKey" VARCHAR(100) NOT NULL,
    "settingScope" VARCHAR(40) NOT NULL CHECK ("settingScope" IN ('resource_minutes_source', 'resource_capacity', 'same_model_resource_groups')),
    "version" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "PSBoardSettingsVersion_pkey" PRIMARY KEY ("csvDashboardId", "siteKey", "settingScope"),
    CONSTRAINT "PSBoardSettingsVersion_dashboard_fkey" FOREIGN KEY ("csvDashboardId") REFERENCES "CsvDashboard"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
