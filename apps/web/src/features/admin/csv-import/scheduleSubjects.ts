import { FIXED_CSV_DASHBOARD_GMAIL_SUBJECTS, PROCEDURE_MATERIAL_APP_GMAIL_SUBJECT } from '@raspi-system/shared-types';

import {
  FIXED_GMAIL_SUBJECT_BY_TARGET_TYPE,
  ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS,
  PROCEDURE_MATERIAL_GMAIL_SUBJECT_TOKEN
} from '../../../api/backup';
import { uniqueNonEmpty } from '../../../lib/unique-non-empty';

import type { CsvImportConfig, CsvImportSchedule, CsvImportSubjectPattern } from '../../../api/backup';
import type { CsvDashboard } from '../../../api/domains/csv-visualization';

type ScheduleSubjectSources = {
  patterns: CsvImportSubjectPattern[];
  dashboards: Pick<CsvDashboard, 'id' | 'gmailSubjectPattern'>[];
  /** 取込設定。読めていない間（undefined）はマスタ系の件名を出さない */
  configs?: Pick<CsvImportConfig, 'importType' | 'enabled' | 'allowedScheduledImport'>[];
  defaultProvider?: string;
};

/**
 * スケジュールが取り込む Gmail の件名を、API の取込と同じ決め方・順で並べる。
 * 取得手段はスケジュールの provider、無ければ全体設定の storage.provider。Gmail 以外は出さない。
 * - csvDashboards: 件名パターン（有効・そのダッシュボード）→ ダッシュボードの件名。無効なダッシュボードは出さない
 *   ただし API が毎回件名を戻して有効にする固定のダッシュボードは、一覧に無くても固定の件名を出す
 * - 件名が固定の種別: その件名（D社日程会議議事録は件名で絞らないので出さない）
 * - マスタ系: 件名パターン（有効・その種別）→ スケジュールに書かれた件名。
 *   API は種別ごとに最初の対象の候補を使い回すので、同じ種別は最初の対象だけ。
 *   有効な設定で自動取込を禁止した種別は出さない（無効な設定は API も使わない）
 */
export function scheduleGmailSubjects(
  schedule: Pick<CsvImportSchedule, 'provider' | 'targets'>,
  { patterns, dashboards, configs, defaultProvider }: ScheduleSubjectSources
): string[] {
  if ((schedule.provider || defaultProvider) !== 'gmail') return [];

  const candidates: (string | null | undefined)[] = [];
  const enabledPatterns = (match: (pattern: CsvImportSubjectPattern) => boolean) =>
    patterns.filter((pattern) => pattern.enabled && match(pattern)).map((pattern) => pattern.pattern);
  const seenTypes = new Set<string>();

  for (const target of schedule.targets ?? []) {
    if (target.type === 'csvDashboards') {
      const fixedSubject = Object.hasOwn(FIXED_CSV_DASHBOARD_GMAIL_SUBJECTS, target.source)
        ? FIXED_CSV_DASHBOARD_GMAIL_SUBJECTS[target.source]
        : undefined;
      const dashboard = dashboards.find(({ id }) => id === target.source);
      if (!fixedSubject && !dashboard) continue;
      candidates.push(...enabledPatterns((p) => p.importType === 'csvDashboards' && p.dashboardId === target.source));
      candidates.push(fixedSubject ?? dashboard?.gmailSubjectPattern);
    } else if (target.type === 'itemInventoryGmail') {
      candidates.push(...ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS);
    } else if (target.type === 'procedureMaterialGmail') {
      candidates.push(PROCEDURE_MATERIAL_GMAIL_SUBJECT_TOKEN, PROCEDURE_MATERIAL_APP_GMAIL_SUBJECT);
    } else if (target.type === 'dScheduleMinutesGmail') {
      continue;
    } else if (FIXED_GMAIL_SUBJECT_BY_TARGET_TYPE[target.type]) {
      candidates.push(FIXED_GMAIL_SUBJECT_BY_TARGET_TYPE[target.type]);
    } else {
      if (!configs || seenTypes.has(target.type)) continue;
      const config = configs.find(({ importType }) => importType === target.type);
      if (config?.enabled && !config.allowedScheduledImport) continue;
      seenTypes.add(target.type);
      candidates.push(...enabledPatterns((p) => p.importType === target.type), target.source);
    }
  }

  return uniqueNonEmpty(candidates);
}
