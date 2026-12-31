import type { Prisma } from '@prisma/client';
import { TERMINAL_AGENT_NOTICE_NAMES } from '@raspi-system/shared-types';
import { minutesName, type DScheduleMinutesKind } from '../production-schedule/d-schedule-minutes/minutes-kind.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { isMonitoredClient, loadHeartbeatAlertConfig } from '../clients/client-heartbeat-alert-policy.js';
import { isKioskNetworkError, type ClientTelemetryLogEntry } from '../clients/client-telemetry-alert-policy.js';

import { deliverStorageGroupNotice, GROUPED_STORAGE_SIGNALS } from './storage-group-notice.js';
import { deliverSystemNotice, type SystemNotice, resolveInactiveFileNotices, fileNoticeExpiryMs, FILE_NOTICE_PREFIX, STORAGE_ERROR_REPEAT_MS } from './system-notice.service.js';

const storageNoticeText: Record<string, { subject: string; body: string }> = {
  root_filesystem_read_only: { subject: 'SDカード', body: 'SDカードに書き込めなくなっています。' },
  kernel_storage_error: { subject: 'SDカード', body: 'SDカードで読み書きの失敗が出ています。' },
  ext4_errors_recorded: { subject: 'SDカード', body: 'SDカードに異常の記録があります。' },
  storage_write_rate_high: { subject: 'SDカード', body: 'SDカードへの書き込みが多くなっています。' },
  power_undervoltage_current: { subject: '電源', body: '電源の電圧が下がっています。' },
  power_undervoltage_since_boot: { subject: '電源', body: '電源の電圧が下がっています。' },
  power_throttled_current: { subject: '電源', body: '電源の電圧が下がっています。' },
  root_inode_usage_high: { subject: '空き容量', body: '保存できるファイル数の残りが少なくなっています。' }
};

export async function terminalNoticeLabel(clientId: string): Promise<string> {
  const device = await prisma.clientDevice.findFirst({
    where: { statusClientId: clientId }, orderBy: { id: 'asc' }, select: { location: true, name: true }
  });
  // A bare registered name such as "Mac" does not tell staff which machine it is.
  return device?.location?.trim() || (device?.name ? `${device.name}（${clientId}）` : clientId);
}

// Called for stored or deduped alerts (or sanitized terminal/OS update recovery events), not a second alert policy.
// With tx, the notice joins the caller's transaction and failures are rethrown so the caller rolls back and retries.
export async function deliverTelemetryNotice(
  clientId: string,
  entry: ClientTelemetryLogEntry,
  tx?: Prisma.TransactionClient
): Promise<void> {
  try {
    if (!isMonitoredClient(clientId, loadHeartbeatAlertConfig())) return;
    const context = entry.context;
    if (!context) return;
    const category = context.category;
    const network = category === 'kiosk_ui_error' && isKioskNetworkError(context.kind);
    if (!['terminal_agent_health', 'storage_health', 'kiosk_ui_error', 'os_update_health'].includes(String(category))) return;
    // Disk usage already has a periodic notice with recovery handling.
    if (category === 'storage_health' && context.signal === 'root_disk_usage_high') return;
    const storageText = storageNoticeText[String(context.signal)];
    if (category === 'storage_health' && storageText && GROUPED_STORAGE_SIGNALS.includes(String(context.signal))) {
      await deliverStorageGroupNotice(clientId, String(context.signal), entry.level === 'ERROR', storageText, terminalNoticeLabel);
      return;
    }
    const label = await terminalNoticeLabel(clientId);
    const agentNames: Record<string, string> = TERMINAL_AGENT_NOTICE_NAMES;
    const subject = category === 'terminal_agent_health' ? agentNames[String(context.agent)] ?? '周辺機器'
      : category === 'os_update_health' ? 'OS更新'
      : category === 'storage_health' ? storageText?.subject ?? '保存装置' : network ? '回線' : '画面';
    const key = JSON.stringify([category, clientId, ...(category === 'terminal_agent_health' ? [context.agent] : []),
      category === 'kiosk_ui_error' ? context.clientDeviceId ?? clientId : context.signal ?? 'unknown_signal', ...(network ? ['network'] : [])]);
    const notice: SystemNotice = {
      key, title: `${label} ${subject}`,
      ...(category === 'storage_health' && entry.level === 'ERROR'
        && ['ext4_errors_recorded', 'kernel_storage_error', 'root_filesystem_read_only'].includes(String(context.signal))
        ? { repeatMs: STORAGE_ERROR_REPEAT_MS } : {}),
      body: category === 'terminal_agent_health' ? (context.signal === 'queue' ? `${subject}の送信が滞っています。`
          : context.signal === 'multiple' ? `${subject}が2台以上つながっています。1台にしてください。`
          : context.signal === 'reader' || context.signal === 'runtime' ? `${subject}がつながっていません。` : `${subject}が応答しません。`)
        : category === 'os_update_health' ? (context.signal === 'os_security_update_failed' ? 'OSの安全更新を入れられませんでした。' : 'OSの安全更新が2週間以上入っていません。')
        : category === 'storage_health' ? storageText?.body ?? '保存装置の確認が必要です。'
          : network ? '回線が遅い・つながりにくい状態です。画面自体の異常を示す通知ではありません。' : '画面でエラーが続いています。',
      state: (category === 'terminal_agent_health' || category === 'os_update_health') && context.action === 'recovery' ? 'recovered' : 'open'
    };
    if (tx) await deliverSystemNotice(notice, new Date(), tx);
    else await deliverSystemNotice(notice);
  } catch (err) {
    if (tx) throw err;
    logger.warn({ err, clientId }, '[SystemNotice] Telemetry notice failed');
  }
}

// Check the persisted previous occurrence before upsert, including after a long API outage.
export async function expireFileAlertNotice(type: string | undefined, timestamp: Date): Promise<void> {
  if (!type?.trim()) return;
  try {
    await resolveInactiveFileNotices(timestamp, type);
  } catch (err) {
    logger.warn({ err, type }, '[SystemNotice] File notice expiry failed');
  }
}

const fileAlertText = new Map([
  ['rkhunter-warning', { title: 'システムの安全確認', body: '安全確認で注意事項が見つかりました。' }],
  ['offline-dr-copy-overdue', {
    title: 'USBメモリの控え',
    body: 'USBメモリへの写しから30日以上たっています。Pi5に挿して写してください。'
  }]
]);

export async function deliverFileAlertNotice(type: string | undefined, timestamp: Date, now = new Date(), message?: string): Promise<void> {
  if (!type?.trim() || now.getTime() - timestamp.getTime() >= fileNoticeExpiryMs(type)) return;
  try {
    const text = type === 'pi5-watchdog-recovered'
      // Event time dedupes re-ingestion, while each later recovery can append immediately.
      ? { title: '業務用Pi5の復旧', body: message?.trim().slice(0, 500) || '業務用Pi5が戻りました。', repeatMs: 1 }
      : type === 'storage-backup-pi4-sd-failed'
        // The message names the terminals that were not backed up; each weekly failure appends its own.
        ? { title: '端末のバックアップ', body: message?.trim().slice(0, 500) || '端末のSDカードのバックアップが失敗しました。', repeatMs: 1 }
        : type.startsWith('pi5-scheduled-job-failed:')
          // One thread per failed systemd unit (the type ends with its name), so a second unit's failure is not hidden for 24 hours.
          ? { title: 'Pi5 の定期処理', body: message?.trim().slice(0, 500) || 'Pi5 の定期処理が失敗しました。' }
          : fileAlertText.get(type) ?? { title: 'システムの確認', body: 'システムの確認が必要です。' };
    await deliverSystemNotice({ key: `${FILE_NOTICE_PREFIX}${type}`, state: 'open', ...text }, timestamp);
  } catch (err) {
    logger.warn({ err, type }, '[SystemNotice] File alert notice failed');
  }
}

const minutesWarningExplanations: Record<string, string> = {
  STALE_FILE: 'より新しい議事録の内容を残しました',
  DUPLICATE_SEIBAN: '同じ製番の日付が重複して一致しません',
  MERGED_ACROSS_HEADERS: '別の見出し列にまたがる結合セルです', UNREADABLE_ALIAS: '別名の製番を判別できません',
  UNREADABLE_DATE: '日付として読めません', INVALID_SEIBAN: '製番の形式が不正です',
  UNKNOWN_STAR: '処理出しの記号を判別できません', NOT_IN_SCHEDULE: '生産日程にありません',
  MANUAL_DUE_EXISTS_FIRST_TIME: '手入力の納期が登録されています', REGISTRATION_LIMIT: '登録製番の上限を超えました',
  FILENAME_DATE_MISMATCH: 'ファイル名の日付と受信日が離れています', MULTIPLE_SCHEDULE_SHEETS: '日程表の候補が複数あります',
  AMBIGUOUS_YEAR: '日付の年を一意に決められません', MERGED_ACROSS_BLOCKS: '製番をまたぐ結合セルです',
  FORMULA_NO_RESULT: '数式の計算結果がありません', BLOCK_SHAPE: '製番の4行構成が想定と異なります',
  MISSING_BLOCK_NUMBER: '先頭の番号1が無い行を読み取りました',
  UNREADABLE_SECTION: '製番と部品の列を特定できず、この区分で読み飛ばした行があります',
};

export async function deliverDScheduleMinutesNotice(
  messageId: string,
  warnings: import('../production-schedule/d-schedule-minutes/parse-d-schedule-minutes.js').DScheduleMinutesWarning[],
  kind: DScheduleMinutesKind = 'D_COMPANY'
): Promise<void> {
  // Many internal production numbers are outside the schedule by design; keep them in the import history only.
  // Large due changes are applied as read and need no confirmation, so they stay in the import history too.
  warnings = warnings.filter((warning) => warning.code !== 'LARGE_DUE_CHANGE' && !(kind === 'INTERNAL' && warning.code === 'NOT_IN_SCHEDULE'));
  if (warnings.length === 0) return;
  const name = minutesName(kind);
  const compact = (value: string | null) => (value ?? '—').replace(/\s+/g, ' ').slice(0, 120);
  const body = [
    `${name}の取込で確認が必要な箇所が${warnings.length}件あります。`,
    ...warnings.slice(0, 20).map((warning) => `製番 ${compact(warning.seiban)} / ${compact(warning.cell)} / 「${compact(warning.rawText)}」: ${minutesWarningExplanations[warning.code] ?? '内容を確認してください'}`),
    ...(warnings.length > 20 ? [`ほか${warnings.length - 20}件（取込履歴で確認できます）。`] : []),
  ].join('\n');
  await deliverSystemNotice({ key: kind === 'D_COMPANY' ? `d-schedule-minutes:${messageId}` : `d-schedule-minutes:${messageId}:${kind}`, title: `${name}の確認`, body, state: 'open', once: true });
}
