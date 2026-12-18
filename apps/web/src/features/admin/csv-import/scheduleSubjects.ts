import {
  FIXED_GMAIL_SUBJECT_BY_TARGET_TYPE,
  ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS,
  PROCEDURE_MATERIAL_GMAIL_SUBJECT_TOKEN
} from '../../../api/backup';

/** 要領書の素材アプリから送るメールの件名（API の PROCEDURE_MATERIAL_APP_GMAIL_SUBJECT と同じ） */
const PROCEDURE_MATERIAL_APP_GMAIL_SUBJECT = 'ProcedureMaterial';

import type { CsvImportSchedule, CsvImportSubjectPattern } from '../../../api/backup';
import type { CsvDashboard } from '../../../api/domains/csv-visualization';

/**
 * スケジュールが取り込む Gmail の件名を、API の取込と同じ順で並べる。
 * 取得手段はスケジュールの provider、無ければ全体設定の storage.provider（API と同じ）。
 * - csvDashboards: Gmail のときだけ、件名パターン（有効・そのダッシュボード）→ ダッシュボードの件名
 * - 件名が固定の種別: その件名（D社日程会議議事録は件名で絞らないので出さない）
 * - マスタ系: Gmail のときだけ、件名パターン（有効・その種別）→ スケジュールに書かれた件名
 */
export function scheduleGmailSubjects(
  schedule: Pick<CsvImportSchedule, 'provider' | 'targets'>,
  patterns: CsvImportSubjectPattern[],
  dashboards: Pick<CsvDashboard, 'id' | 'gmailSubjectPattern'>[],
  defaultProvider?: string
): string[] {
  const isGmail = (schedule.provider || defaultProvider) === 'gmail';
  const subjects: string[] = [];
  const add = (subject: string | null | undefined) => {
    const trimmed = subject?.trim();
    if (trimmed && !subjects.includes(trimmed)) subjects.push(trimmed);
  };
  const enabledPatterns = (match: (pattern: CsvImportSubjectPattern) => boolean) =>
    patterns.filter((pattern) => pattern.enabled && match(pattern)).forEach((pattern) => add(pattern.pattern));

  for (const target of schedule.targets ?? []) {
    if (target.type === 'csvDashboards') {
      // 無効なダッシュボードは取込で飛ばされ、一覧（有効のみ）にも無い
      const dashboard = dashboards.find(({ id }) => id === target.source);
      if (!isGmail || !dashboard) continue;
      enabledPatterns((p) => p.importType === 'csvDashboards' && p.dashboardId === target.source);
      add(dashboard.gmailSubjectPattern);
    } else if (target.type === 'itemInventoryGmail') {
      ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS.forEach(add);
    } else if (target.type === 'procedureMaterialGmail') {
      add(PROCEDURE_MATERIAL_GMAIL_SUBJECT_TOKEN);
      add(PROCEDURE_MATERIAL_APP_GMAIL_SUBJECT);
    } else if (target.type === 'dScheduleMinutesGmail') {
      continue;
    } else if (FIXED_GMAIL_SUBJECT_BY_TARGET_TYPE[target.type]) {
      add(FIXED_GMAIL_SUBJECT_BY_TARGET_TYPE[target.type]);
    } else if (isGmail) {
      enabledPatterns((p) => p.importType === target.type);
      add(target.source);
    }
  }
  return subjects;
}
