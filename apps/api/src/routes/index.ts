import { registerWatchCameraRoutes } from './watch-camera/index.js';
import { registerJigPlacementRoutes } from './jig-placement.js';
import { registerPalletTrackingRoutes } from './pallet-tracking/index.js';
import type { FastifyInstance } from 'fastify';
import { registerSystemRoutes } from './system/index.js';
import { registerAuthRoutes } from './auth.js';
import { registerAssemblyRoutes } from './assembly/index.js';
import { registerToolsRoutes } from './tools/index.js';
import { registerClientRoutes } from './clients/index.js';
import { registerKioskRoutes } from './kiosk/index.js';
import { registerImportRoutes } from './imports.js';
import { registerStorageRoutes } from './storage/index.js';
import { registerSignageRoutes } from './signage/index.js';
import { registerMeasuringInstrumentRoutes } from './measuring-instruments/index.js';
import { registerRiggingRoutes } from './rigging/index.js';
import { registerBackupRoutes } from './backup.js';
import { registerGmailOAuthRoutes } from './gmail/oauth.js';
import { registerGmailConfigRoutes } from './gmail/config.js';
import { registerWeeklySummaryRoutes } from './gmail/weekly-summary.js';
import { registerWebRTCRoutes } from './webrtc/index.js';
import { registerCsvDashboardRoutes } from './csv-dashboards/index.js';
import { registerCsvImportSubjectPatternRoutes } from './csv-import-subject-patterns.js';
import { registerCsvImportConfigRoutes } from './csv-import-configs.js';
import { registerVisualizationRoutes } from './visualizations/index.js';
import { registerProductionScheduleSettingsRoutes } from './production-schedule-settings.js';
import { registerKioskSettingsRoutes } from './kiosk-settings.js';
import { registerKioskDocumentRoutes } from './kiosk-documents.js';
import { registerPartMeasurementRoutes } from './part-measurement/index.js';
import { registerStocktakeRoutes } from './stocktake/index.js';
import { registerMobilePlacementRoutes } from './mobile-placement/index.js';
import { registerLoanReportRoutes } from './reports/loan-report.js';
import { registerTorqueWrenchRoutes } from './torque-wrenches/index.js';
import { registerTorqueTrainingRoutes } from './torque-training/index.js';
import { registerWorkInstructionRoutes } from './work-instructions/index.js';
import { registerKioskProcedureBoardRoutes } from './kiosk-procedure-boards.js';
import { registerHermesKnowledgeRoutes } from './hermes-knowledge.js';
import { registerItemInventoryRoutes } from './item-inventory/index.js';
import { registerMachineSignalRoutes } from './machine-signal/index.js';
import { registerKioskTagDeskRoutes } from './kiosk/tag-desk.js';
import { registerUiEventsRoutes } from './telemetry/ui-events.js';

/**
 * すべてのルートを登録
 *
 * 注記: レート制限プラグインの登録は `app.ts` 側で一元実施する。
 * 端末が呼ぶ経路は、各ハンドラの `config.rateLimit` で端末向けの上限を指定する。
 */
export async function registerRoutes(app: FastifyInstance): Promise<void> {
  await app.register(
    async (subApp) => {
      await registerSystemRoutes(subApp);
      await registerAuthRoutes(subApp);
      await registerAssemblyRoutes(subApp);
      registerHermesKnowledgeRoutes(subApp);
      registerKioskProcedureBoardRoutes(subApp);
      await registerTorqueWrenchRoutes(subApp);
      await registerTorqueTrainingRoutes(subApp);

      // ツール管理モジュール（パス: /api/tools/*）
      await registerToolsRoutes(subApp);
      // 計測機器管理モジュール（パス: /api/measuring-instruments/*）
      await registerMeasuringInstrumentRoutes(subApp);
      // 吊具管理モジュール（パス: /api/rigging-gears/*）
      await registerRiggingRoutes(subApp);

      await registerClientRoutes(subApp);
      await registerKioskRoutes(subApp);
      registerKioskDocumentRoutes(subApp);
      await registerPartMeasurementRoutes(subApp);
      await registerMobilePlacementRoutes(subApp);
      registerStocktakeRoutes(subApp);
      await registerWatchCameraRoutes(subApp);
      await registerPalletTrackingRoutes(subApp);
      await registerJigPlacementRoutes(subApp);
      await registerImportRoutes(subApp);
      await registerStorageRoutes(subApp);
      await registerSignageRoutes(subApp);
      await registerBackupRoutes(subApp);
      // Gmail OAuth認証ルート
      registerGmailOAuthRoutes(subApp);
      // Gmail設定管理ルート
      registerGmailConfigRoutes(subApp);
      registerWeeklySummaryRoutes(subApp);
      // WebRTCシグナリングルート
      await registerWebRTCRoutes(subApp);
      // CSVダッシュボード管理ルート
      registerCsvDashboardRoutes(subApp);
      // 可視化ダッシュボード管理ルート
      registerVisualizationRoutes(subApp);
      // CSVインポート件名パターン管理ルート
      registerCsvImportSubjectPatternRoutes(subApp);
      // CSVインポート設定管理ルート（マスターデータ）
      registerCsvImportConfigRoutes(subApp);
      // 生産スケジュール設定管理ルート
      registerProductionScheduleSettingsRoutes(subApp);
      // キオスク UX 設定管理ルート
      registerKioskSettingsRoutes(subApp);
      // 管理コンソール向けレポート
      registerLoanReportRoutes(subApp);
      // SharePoint作業要領の取り込み・参照
      registerWorkInstructionRoutes(subApp);
      registerItemInventoryRoutes(subApp);
      // 設備稼働ログ（信号灯センサーの日報）の可視化と設定
      registerMachineSignalRoutes(subApp);
      // キオスク「タグ管理」（NFCタグの付け外しとマスター編集）
      await registerKioskTagDeskRoutes(subApp);
      // 軽量 UI 操作テレメトリ（DB 書込なし・構造化ログのみ）
      registerUiEventsRoutes(subApp);
    },
    { prefix: '/api' },
  );
}
