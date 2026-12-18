import { api } from './client';

// バックアップ履歴の型定義
export type BackupOperationType = 'BACKUP' | 'RESTORE';
export type BackupStatus = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
export type BackupFileStatus = 'EXISTS' | 'DELETED';

export interface BackupHistory {
  id: string;
  operationType: BackupOperationType;
  targetKind: string;
  targetSource: string;
  backupPath?: string | null;
  storageProvider: string;
  status: BackupStatus;
  fileStatus: BackupFileStatus; // ファイルの存在状態
  sizeBytes?: number | null;
  hash?: string | null;
  summary?: Record<string, unknown> | null;
  errorMessage?: string | null;
  startedAt: string;
  completedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BackupHistoryListResponse {
  history: BackupHistory[];
  total: number;
  offset: number;
  limit: number;
}

export interface BackupHistoryFilters {
  operationType?: BackupOperationType;
  targetKind?: string;
  status?: BackupStatus;
  startDate?: string;
  endDate?: string;
  offset?: number;
  limit?: number;
}

// CSVインポートターゲットの型定義
export interface CsvImportTarget {
  type: 'employees' | 'items' | 'measuringInstruments' | 'riggingGears' | 'machines' | 'csvDashboards' | 'productionActualHours' | 'itemInventoryGmail' | 'machineSignalGmail' | 'procedureMaterialGmail' | 'dScheduleMinutesGmail';
  source: string; // Dropbox用: パス、Gmail用: 件名パターン、CSVダッシュボード用: ダッシュボードID
}

export const PROCEDURE_MATERIAL_GMAIL_SUBJECT_TOKEN = '[Procedure-material]';
/** 要領書の素材アプリから送るメールの件名（API の PROCEDURE_MATERIAL_APP_GMAIL_SUBJECT と同じ） */
export const PROCEDURE_MATERIAL_APP_GMAIL_SUBJECT = 'ProcedureMaterial';
export const ITEM_INVENTORY_GMAIL_SUBJECT_TOKEN = '[ItemlistRaspi-photo]';
export const ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS = [ITEM_INVENTORY_GMAIL_SUBJECT_TOKEN, '[ItemlistRaspi-photo-sendai]'] as const;
/** 設備稼働ログ（信号灯センサーの日報）のメール件名。専用の取り込みが使う固定値 */
export const MACHINE_SIGNAL_GMAIL_SUBJECT = 'AirGridFlexSignal';

/** 件名が固定の取込種別と、その件名。 */
export const FIXED_GMAIL_SUBJECT_BY_TARGET_TYPE: Partial<Record<CsvImportTarget['type'], string>> = {
  procedureMaterialGmail: PROCEDURE_MATERIAL_GMAIL_SUBJECT_TOKEN,
  itemInventoryGmail: ITEM_INVENTORY_GMAIL_SUBJECT_TOKEN,
  machineSignalGmail: MACHINE_SIGNAL_GMAIL_SUBJECT
};

export type CsvImportSubjectPatternType =
  | 'employees'
  | 'items'
  | 'measuringInstruments'
  | 'riggingGears'
  | 'machines'
  | 'csvDashboards';

export interface CsvImportSubjectPattern {
  id: string;
  importType: CsvImportSubjectPatternType;
  dashboardId?: string | null;
  pattern: string;
  priority: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export type CsvImportConfigType = 'employees' | 'items' | 'measuringInstruments' | 'riggingGears' | 'machines';
export type CsvImportStrategy = 'UPSERT' | 'REPLACE';

export interface CsvImportColumnDefinition {
  internalName: string;
  displayName: string;
  csvHeaderCandidates: string[];
  dataType: 'string' | 'number' | 'date' | 'boolean';
  order: number;
  required?: boolean;
}

export interface CsvImportConfig {
  id: string;
  importType: CsvImportConfigType;
  enabled: boolean;
  allowedManualImport: boolean;
  allowedScheduledImport: boolean;
  importStrategy: CsvImportStrategy;
  columnDefinitions: CsvImportColumnDefinition[];
  createdAt: string;
  updatedAt: string;
}

export type CsvImportNight = { startHour: number; endHour: number; intervalMinutes: number | null; startMinute: number };

// CSVインポートスケジュールの型定義
export interface CsvImportSchedule {
  id: string;
  name?: string;
  provider?: 'dropbox' | 'gmail'; // プロバイダーを選択可能に（オプション、デフォルト: storage.provider）
  // 新形式: targets配列
  targets?: CsvImportTarget[];
  // 旧形式: 後方互換のため残す
  employeesPath?: string;
  itemsPath?: string;
  schedule: string;
  night?: CsvImportNight | null;
  timezone?: string;
  enabled: boolean;
  replaceExisting: boolean;
  autoBackupAfterImport?: {
    enabled: boolean;
    targets: ('csv' | 'database' | 'all')[];
  };
  retryConfig?: {
    maxRetries: number;
    retryInterval: number; // 秒
    exponentialBackoff: boolean;
  };
  metadata?: Record<string, unknown>;
}

export interface CsvImportScheduleListResponse {
  runningScheduleIds?: string[];
  schedules: CsvImportSchedule[];
  warnings?: string[];
}

export interface CsvImportScheduleMutationResponse {
  schedule: CsvImportSchedule;
  warnings: string[];
}

// バックアップ履歴API
export async function getBackupHistory(filters?: BackupHistoryFilters): Promise<BackupHistoryListResponse> {
  const params = new URLSearchParams();
  if (filters?.operationType) params.append('operationType', filters.operationType);
  if (filters?.targetKind) params.append('targetKind', filters.targetKind);
  if (filters?.status) params.append('status', filters.status);
  if (filters?.startDate) params.append('startDate', filters.startDate);
  if (filters?.endDate) params.append('endDate', filters.endDate);
  if (filters?.offset !== undefined) params.append('offset', filters.offset.toString());
  if (filters?.limit !== undefined) params.append('limit', filters.limit.toString());

  const { data } = await api.get<BackupHistoryListResponse>(`/backup/history?${params.toString()}`);
  return data;
}

export async function getBackupHistoryById(id: string): Promise<BackupHistory> {
  const { data } = await api.get<BackupHistory>(`/backup/history/${id}`);
  return data;
}

// DropboxからのリストアAPI
export interface RestoreFromDropboxRequest {
  backupPath: string;
  targetKind?: 'database' | 'csv';
  verifyIntegrity?: boolean;
  preBackup?: boolean;
  expectedSize?: number;
  expectedHash?: string;
}

export interface RestoreFromDropboxResponse {
  success: boolean;
  message: string;
  backupPath: string;
  timestamp: string;
  historyId: string;
}

export async function restoreFromDropbox(request: RestoreFromDropboxRequest): Promise<RestoreFromDropboxResponse> {
  const { data } = await api.post<RestoreFromDropboxResponse>('/backup/restore/from-dropbox', request);
  return data;
}

export interface RestoreDryRunResponse {
  backupPath: string;
  normalizedBackupPath: string;
  targetKind: string;
  targetSource: string;
  storageProvider: string;
  exists: boolean;
  sizeBytes: number | null;
  modifiedAt: string | null;
  preBackupDefault: boolean;
}

export async function restoreDryRun(request: {
  backupPath: string;
  targetKind?: string;
  storage?: {
    provider: 'local' | 'dropbox';
    options?: Record<string, unknown>;
  };
}): Promise<RestoreDryRunResponse> {
  const { data } = await api.post<RestoreDryRunResponse>('/backup/restore/dry-run', request);
  return data;
}

// CSVインポートスケジュールAPI
export async function getCsvImportSchedules(): Promise<CsvImportScheduleListResponse> {
  const { data } = await api.get<CsvImportScheduleListResponse>('/imports/schedule');
  return data;
}

export interface DScheduleMinutesImportRun {
  id: string;
  kind: 'D_COMPANY' | 'INTERNAL';
  filename: string;
  meetingDate: string;
  receivedAt: string;
  createdAt: string;
  status: string;
  hasOriginalFile: boolean;
}

export interface DScheduleMinutesReimportResult {
  id: string;
  status: string;
  warningCounts: Record<string, number>;
  autoRegistrationSkipped?: 'STALE_FILE';
}

export async function getDScheduleMinutesImportRuns() {
  const { data } = await api.get<{ runs: DScheduleMinutesImportRun[] }>('/imports/d-schedule-minutes/runs');
  return data.runs;
}

export async function reimportDScheduleMinutesOriginal(id: string) {
  const { data } = await api.post<DScheduleMinutesReimportResult>(`/imports/d-schedule-minutes/runs/${encodeURIComponent(id)}/reimport`, {}, { timeout: 180_000 });
  return data;
}

export interface CsvImportHistoryRun {
  id: string;
  scheduleId: string;
  status: string;
  startedAt: string;
  completedAt?: string | null;
}

/** 直近の取込履歴（所要時間の実績を出すために使う） */
export async function getRecentCsvImportHistory(limit = 500): Promise<{ histories: CsvImportHistoryRun[] }> {
  const { data } = await api.get<{ histories: CsvImportHistoryRun[] }>(`/imports/history?limit=${limit}`);
  return data;
}

export async function createCsvImportSchedule(schedule: Omit<CsvImportSchedule, 'id'> & { id: string }): Promise<CsvImportScheduleMutationResponse> {
  const { data } = await api.post<CsvImportScheduleMutationResponse>('/imports/schedule', schedule);
  return data;
}

export async function updateCsvImportSchedule(id: string, schedule: Partial<CsvImportSchedule>): Promise<CsvImportScheduleMutationResponse> {
  const { data } = await api.put<CsvImportScheduleMutationResponse>(`/imports/schedule/${id}`, schedule);
  return data;
}

export async function deleteCsvImportSchedule(id: string): Promise<{ message: string }> {
  const { data } = await api.delete<{ message: string }>(`/imports/schedule/${id}`);
  return data;
}

export async function runCsvImportSchedule(id: string): Promise<{
  message: string;
  accepted?: boolean;
  mode?: 'background';
  scheduleId?: string;
  summary?: unknown;
}> {
  const { data } = await api.post<{
    message: string;
    accepted?: boolean;
    mode?: 'background';
    scheduleId?: string;
    summary?: unknown;
  }>(`/imports/schedule/${id}/run`, {});
  return data;
}

export async function getCsvImportSubjectPatterns(importType?: CsvImportSubjectPatternType, dashboardId?: string) {
  const { data } = await api.get<{ patterns: CsvImportSubjectPattern[] }>('/csv-import-subject-patterns', {
    params: importType ? { importType, dashboardId } : dashboardId ? { dashboardId } : undefined
  });
  return data;
}

export async function createCsvImportSubjectPattern(payload: {
  importType: CsvImportSubjectPatternType;
  dashboardId?: string | null;
  pattern: string;
  priority?: number;
  enabled?: boolean;
}) {
  const { data } = await api.post<{ pattern: CsvImportSubjectPattern }>(
    '/csv-import-subject-patterns',
    payload
  );
  return data.pattern;
}

export async function updateCsvImportSubjectPattern(
  id: string,
  payload: Partial<Pick<CsvImportSubjectPattern, 'pattern' | 'priority' | 'enabled'>>
) {
  const { data } = await api.put<{ pattern: CsvImportSubjectPattern }>(
    `/csv-import-subject-patterns/${id}`,
    payload
  );
  return data.pattern;
}

export async function deleteCsvImportSubjectPattern(id: string) {
  const { data } = await api.delete<{ success: boolean }>(`/csv-import-subject-patterns/${id}`);
  return data;
}

export async function reorderCsvImportSubjectPatterns(payload: {
  importType: CsvImportSubjectPatternType;
  dashboardId?: string | null;
  orderedIds: string[];
}) {
  const { data } = await api.post<{ patterns: CsvImportSubjectPattern[] }>(
    '/csv-import-subject-patterns/reorder',
    payload
  );
  return data.patterns;
}

export async function getCsvImportConfigs() {
  const { data } = await api.get<{ configs: CsvImportConfig[] }>('/csv-import-configs');
  return data.configs;
}

export async function getCsvImportConfig(importType: CsvImportConfigType) {
  const { data } = await api.get<{ config: CsvImportConfig | null }>(`/csv-import-configs/${importType}`);
  return data.config;
}

export async function upsertCsvImportConfig(importType: CsvImportConfigType, payload: {
  enabled: boolean;
  allowedManualImport: boolean;
  allowedScheduledImport: boolean;
  importStrategy: CsvImportStrategy;
  columnDefinitions: CsvImportColumnDefinition[];
}) {
  const { data } = await api.put<{ config: CsvImportConfig }>(`/csv-import-configs/${importType}`, payload);
  return data.config;
}

// バックアップ設定の型定義
/** backup.json の kioskDocumentGmailIngest エントリ（API の BackupConfig と整合） */
export interface KioskDocumentGmailIngestSchedule {
  id: string;
  name?: string;
  subjectPattern: string;
  fromEmail?: string;
  schedule: string;
  /** 省略時は API 側デフォルト（true）と同様に有効扱い */
  enabled?: boolean;
}

/** backup.json の Raspberry Pi 在庫写真メール取込設定 */
export interface ItemInventoryGmailIngestConfig {
  enabled: boolean;
  subjectTokens: string[];
  fromEmail?: string;
}

export interface BackupTarget {
  kind: 'database' | 'file' | 'directory' | 'csv' | 'image' | 'client-file' | 'client-directory';
  source: string;
  schedule?: string;
  enabled: boolean;
  storage?: {
    provider?: 'local' | 'dropbox' | 'gmail'; // 対象ごとのストレージプロバイダー（単一、後方互換性のため残す）
    providers?: ('local' | 'dropbox' | 'gmail')[]; // 対象ごとのストレージプロバイダー（複数、Phase 2）
  };
  retention?: {
    days?: number; // 保持日数（例: 30日）
    maxBackups?: number; // 最大保持数（例: 10件）
  }; // 対象ごとの保持期間設定（Phase 3）
  metadata?: Record<string, unknown>;
}

/** GETの秘密値は設定済みなら[REDACTED]。PUTでは伏字/未指定を保持し、空文字で削除する。 */
export interface BackupConfig {
  storage: {
    provider: 'local' | 'dropbox' | 'gmail';
    options?: {
      basePath?: string;
      // 新構造: provider別名前空間（推奨）
      dropbox?: {
        appKey?: string;
        appSecret?: string;
        accessToken?: string;
        refreshToken?: string;
      };
      gmail?: {
        clientId?: string;
        clientSecret?: string;
        redirectUri?: string;
        accessToken?: string;
        refreshToken?: string;
        subjectPattern?: string;
        fromEmail?: string;
      };
      // 旧構造: 後方互換のため残す（deprecated、読み取りのみ）
      accessToken?: string; // Dropbox用（deprecated: options.dropbox.accessToken を使用）
      refreshToken?: string; // Dropbox用（deprecated: options.dropbox.refreshToken を使用）
      appKey?: string; // Dropbox用（deprecated: options.dropbox.appKey を使用）
      appSecret?: string; // Dropbox用（deprecated: options.dropbox.appSecret を使用）
      clientId?: string; // Gmail用（deprecated: options.gmail.clientId を使用）
      clientSecret?: string; // Gmail用（deprecated: options.gmail.clientSecret を使用）
      redirectUri?: string; // Gmail用（deprecated: options.gmail.redirectUri を使用）
      subjectPattern?: string; // Gmail用（deprecated: options.gmail.subjectPattern を使用）
      fromEmail?: string; // Gmail用（deprecated: options.gmail.fromEmail を使用）
      gmailAccessToken?: string; // deprecated: options.gmail.accessToken を使用
      gmailRefreshToken?: string; // deprecated: options.gmail.refreshToken を使用
    };
  };
  targets: BackupTarget[];
  retention?: {
    days?: number;
    maxBackups?: number;
  };
  csvImports?: CsvImportSchedule[];
  csvImportSubjectPatterns?: {
    employees?: string[];
    items?: string[];
    measuringInstruments?: string[];
    riggingGears?: string[];
    machines?: string[];
  };
  csvImportHistory?: {
    retentionDays?: number;
    cleanupSchedule?: string;
  };
  restoreFromDropbox?: {
    enabled?: boolean;
    verifyIntegrity?: boolean;
    defaultTargetKind?: 'database' | 'csv';
  };
  /** キオスク要領書: Gmail から PDF/HTML 添付を取り込む cron スケジュール */
  kioskDocumentGmailIngest?: KioskDocumentGmailIngestSchedule[];
  /** Raspberry Pi 在庫: Gmail から写真付きマニフェストを取り込む設定 */
  itemInventoryGmailIngest?: ItemInventoryGmailIngestConfig;
  procedureMaterialGmailIngest?: { enabled: boolean; subjectTokens: string[]; fromEmail?: string; allowedSenderDomains: string[] };
}

// バックアップ設定API
export async function getBackupConfig(): Promise<BackupConfig> {
  const { data } = await api.get<BackupConfig>('/backup/config');
  return data;
}

// 伏字を置換せず送ることで、変更していない秘密値と環境変数参照を保持する。
export async function updateBackupConfig(config: BackupConfig): Promise<{ success: boolean }> {
  const { data } = await api.put<{ success: boolean }>('/backup/config', config);
  return data;
}

// バックアップ対象操作API
export async function addBackupTarget(target: Omit<BackupTarget, 'enabled'> & { enabled?: boolean }): Promise<{ success: boolean; target: BackupTarget }> {
  const { data } = await api.post<{ success: boolean; target: BackupTarget }>('/backup/config/targets', target);
  return data;
}

export interface BackupTargetTemplate {
  id: string;
  label: string;
  description?: string;
  target: BackupTarget;
  requiresSource?: boolean;
}

export async function getBackupTargetTemplates(): Promise<{ templates: BackupTargetTemplate[] }> {
  const { data } = await api.get<{ templates: BackupTargetTemplate[] }>('/backup/config/templates');
  return data;
}

export async function addBackupTargetFromTemplate(params: {
  templateId: string;
  overrides?: Partial<BackupTarget>;
}): Promise<{ success: boolean; target: BackupTarget }> {
  const { data } = await api.post<{ success: boolean; target: BackupTarget }>('/backup/config/targets/from-template', params);
  return data;
}

export async function updateBackupTarget(index: number, target: Partial<BackupTarget>): Promise<{ success: boolean; target: BackupTarget }> {
  const { data } = await api.put<{ success: boolean; target: BackupTarget }>(`/backup/config/targets/${index}`, target);
  return data;
}

export async function deleteBackupTarget(index: number): Promise<{ success: boolean; target: BackupTarget }> {
  const { data } = await api.delete<{ success: boolean; target: BackupTarget }>(`/backup/config/targets/${index}`);
  return data;
}

// 手動バックアップ実行API
export interface RunBackupRequest {
  kind: 'database' | 'file' | 'directory' | 'csv' | 'image' | 'client-file' | 'client-directory';
  source: string;
  metadata?: Record<string, unknown>;
}

export interface RunBackupResponse {
  success: boolean;
  path?: string;
  sizeBytes?: number;
  timestamp: string;
  historyId?: string;
}

// Dropbox purge API
export interface PurgeDropboxRequest {
  confirmText: string;
}

export interface PurgeDropboxResponse {
  success: boolean;
  deletedCount: number;
  failedCount: number;
  totalCount: number;
  errors?: string[];
}

export async function purgeDropboxBackups(request: PurgeDropboxRequest): Promise<PurgeDropboxResponse> {
  const { data } = await api.post<PurgeDropboxResponse>('/backup/dropbox/purge', request);
  return data;
}

export async function runBackup(request: RunBackupRequest): Promise<RunBackupResponse> {
  const { data } = await api.post<RunBackupResponse>('/backup', request);
  return data;
}

// Gmail設定の型定義
export interface GmailConfig {
  provider?: 'gmail';
  clientId?: string;
  clientSecret?: string; // マスクされた値（例: "***1234"）
  subjectPattern?: string;
  fromEmail?: string;
  redirectUri?: string;
  hasAccessToken?: boolean;
  hasRefreshToken?: boolean;
}

export interface GmailConfigUpdateRequest {
  clientId?: string;
  clientSecret?: string;
  subjectPattern?: string;
  fromEmail?: string;
  redirectUri?: string;
}

// Gmail設定API
export async function getGmailConfig(): Promise<GmailConfig> {
  const { data } = await api.get<GmailConfig>('/gmail/config');
  return data;
}

export async function updateGmailConfig(config: GmailConfigUpdateRequest): Promise<{ success: boolean; message: string }> {
  const { data } = await api.put<{ success: boolean; message: string }>('/gmail/config', config);
  return data;
}

export async function deleteGmailConfig(): Promise<{ success: boolean; message: string }> {
  const { data } = await api.delete<{ success: boolean; message: string }>('/gmail/config');
  return data;
}

// Gmail OAuth認証API
export interface GmailOAuthAuthorizeResponse {
  authorizationUrl: string;
  state: string;
}

export async function getGmailOAuthAuthorizeUrl(): Promise<GmailOAuthAuthorizeResponse> {
  const { data } = await api.get<GmailOAuthAuthorizeResponse>('/gmail/oauth/authorize');
  return data;
}

export interface GmailOAuthRefreshResponse {
  success: boolean;
  accessToken?: string;
  expiresIn?: number;
}

export async function refreshGmailToken(): Promise<GmailOAuthRefreshResponse> {
  const { data } = await api.post<GmailOAuthRefreshResponse>('/gmail/oauth/refresh', {});
  return data;
}

// 貸出レポート（管理コンソール）
export type LoanReportCategoryKey = 'measuring' | 'rigging' | 'tools';

export interface LoanReportPreviewQuery {
  category: LoanReportCategoryKey;
  periodFrom?: string;
  periodTo?: string;
  monthlyMonths?: number;
  timeZone?: string;
  site?: string;
  author?: string;
  measuringInstrumentId?: string;
  riggingGearId?: string;
  itemId?: string;
}

export interface LoanReportPreviewResponse {
  reportModel: Record<string, unknown>;
  html: string;
}

export async function getLoanReportPreview(params: LoanReportPreviewQuery): Promise<LoanReportPreviewResponse> {
  const { data } = await api.get<LoanReportPreviewResponse>('/reports/loan-report/preview', { params });
  return data;
}

export interface LoanReportGmailDraftRequest extends LoanReportPreviewQuery {
  subject: string;
  to?: string;
}

export interface LoanReportGmailDraftResponse {
  draftId: string;
  messageId?: string;
  reportModel: Record<string, unknown>;
}

export async function createLoanReportGmailDraft(
  body: LoanReportGmailDraftRequest
): Promise<LoanReportGmailDraftResponse> {
  const { data } = await api.post<LoanReportGmailDraftResponse>('/reports/loan-report/gmail-draft', body);
  return data;
}

export interface LoanReportGmailSendRequest extends LoanReportPreviewQuery {
  subject: string;
  to: string;
}

export interface LoanReportGmailSendResponse {
  messageId: string;
  reportModel: Record<string, unknown>;
}

export async function createLoanReportGmailSend(
  body: LoanReportGmailSendRequest
): Promise<LoanReportGmailSendResponse> {
  const { data } = await api.post<LoanReportGmailSendResponse>('/reports/loan-report/gmail-send', body);
  return data;
}

// バックアップ設定の健全性チェックAPI
export interface BackupConfigHealthIssue {
  type: 'collision' | 'drift' | 'missing' | 'coverage_gap';
  severity: 'warning' | 'error';
  message: string;
  details?: Record<string, unknown>;
}

export interface BackupConfigHealth {
  status: 'healthy' | 'warning' | 'error';
  issues: BackupConfigHealthIssue[];
}

export async function getBackupConfigHealth(): Promise<BackupConfigHealth> {
  const { data } = await api.get<BackupConfigHealth>('/backup/config/health');
  return data;
}

// バックアップ設定変更履歴
export interface BackupConfigChange {
  id: string;
  actionType: string;
  actorUserId?: string | null;
  actorUsername?: string | null;
  summary?: string | null;
  diff?: Record<string, unknown> | null;
  snapshotRedacted: BackupConfig;
  createdAt: string;
}

export interface BackupConfigHistoryResponse {
  history: BackupConfigChange[];
  total: number;
  offset: number;
  limit: number;
}

export async function getBackupConfigHistory(params?: { offset?: number; limit?: number }): Promise<BackupConfigHistoryResponse> {
  const query = new URLSearchParams();
  if (params?.offset !== undefined) query.append('offset', params.offset.toString());
  if (params?.limit !== undefined) query.append('limit', params.limit.toString());
  const { data } = await api.get<BackupConfigHistoryResponse>(`/backup/config/history?${query.toString()}`);
  return data;
}

export async function getBackupConfigHistoryById(id: string): Promise<BackupConfigChange> {
  const { data } = await api.get<BackupConfigChange>(`/backup/config/history/${id}`);
  return data;
}
