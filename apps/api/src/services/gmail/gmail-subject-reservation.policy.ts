import { PROCEDURE_MATERIAL_APP_GMAIL_SUBJECT } from '@raspi-system/shared-types';
import type { ProductionSchedulePlant } from '../production-schedule/plant.js';
import { ApiError } from '../../lib/errors.js';

export const ASSEMBLY_PROCEDURE_GMAIL_SUBJECT = 'DocumentASM';
export const D_SCHEDULE_MINUTES_GMAIL_SUBJECT = 'D社日程会議議事録';
/** 設備稼働ログ（信号灯センサーの日報CSV）のメール件名。専用の取り込みが全添付を読む。 */
export const MACHINE_SIGNAL_GMAIL_SUBJECT = 'AirGridFlexSignal';
export const GMAIL_SUBJECT_PATTERN_RESERVED_CODE = 'GMAIL_SUBJECT_PATTERN_RESERVED';

/**
 * SharePoint work-instruction mail is a separate mailbox owner. Keep the
 * canonical bracketed token here so every Gmail consumer applies the same
 * boundary rule before parsing or disposing a message. The subject suffix
 * (for example, an item ID) is deliberately outside this ownership token.
 */
export const WORK_INSTRUCTION_GMAIL_SUBJECT_TOKENS = [
  '[Kakou-Dandori-photo]',
] as const;
const ITEM_INVENTORY_GMAIL_SUBJECTS = [
  { token: '[ItemlistRaspi-photo]', plant: 'mishima' },
  { token: '[ItemlistRaspi-photo-sendai]', plant: 'sendai' },
] as const;
export const ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS = ITEM_INVENTORY_GMAIL_SUBJECTS.map(({ token }) => token);

export { PROCEDURE_MATERIAL_APP_GMAIL_SUBJECT };
export const PROCEDURE_MATERIAL_GMAIL_SUBJECT_TOKENS = ['[Procedure-material]'] as const;

const RESERVED_GMAIL_SUBJECTS = [
  ...ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS.map(subject => ({ subject, owner: '在庫写真' })),
  { subject: D_SCHEDULE_MINUTES_GMAIL_SUBJECT, owner: 'D社日程会議議事録' },
  { subject: PROCEDURE_MATERIAL_APP_GMAIL_SUBJECT, owner: '要領書の素材（アプリ）' },
  { subject: PROCEDURE_MATERIAL_GMAIL_SUBJECT_TOKENS[0], owner: '要領書の素材' },
  { subject: ASSEMBLY_PROCEDURE_GMAIL_SUBJECT, owner: '組立手順書' },
  { subject: MACHINE_SIGNAL_GMAIL_SUBJECT, owner: '設備稼働ログ' },
] as const;

export function normalizeGmailSubjectPattern(value: string): string {
  const trimmed = value.normalize('NFC').trim();
  const withoutLegacyRegexDelimiters =
    trimmed.length >= 2 && trimmed.startsWith('/') && trimmed.endsWith('/')
      ? trimmed.slice(1, -1).trim()
      : trimmed;
  return withoutLegacyRegexDelimiters.toLocaleLowerCase('en-US');
}

/**
 * CSV側は件名の部分一致で照合するため、候補が予約件名に含まれる場合は競合する。
 * 例: DocumentASM / documentasm / ASM はすべて予約件名へ一致する。
 */
function findReservedSubjectMatching(pattern: string): (typeof RESERVED_GMAIL_SUBJECTS)[number] | undefined {
  const normalizedPattern = normalizeGmailSubjectPattern(pattern);
  if (!normalizedPattern) return undefined;
  return RESERVED_GMAIL_SUBJECTS.find((reserved) =>
    normalizeGmailSubjectPattern(reserved.subject).includes(normalizedPattern)
  );
}

export function canCsvSubjectPatternMatchReservedSubject(pattern: string): boolean {
  return findReservedSubjectMatching(pattern) !== undefined;
}

export function assertCsvGmailSubjectPatternAllowed(pattern: string): void {
  const reserved = findReservedSubjectMatching(pattern);
  if (!reserved) return;
  throw new ApiError(
    400,
    `「${reserved.subject}」は${reserved.owner}専用の件名です。このメールに一致するCSV件名パターンは登録できません。`,
    {
      pattern,
      reservedSubject: reserved.subject,
    },
    GMAIL_SUBJECT_PATTERN_RESERVED_CODE
  );
}

/**
 * Return true only when the complete work-instruction token leads the subject.
 * The closing bracket and following boundary are part of the ownership
 * contract, while the suffix after the token remains dynamic and ignored.
 */
export function isWorkInstructionGmailSubject(subject: string): boolean {
  const normalized = subject.normalize('NFC').trim();
  return WORK_INSTRUCTION_GMAIL_SUBJECT_TOKENS.some((token) =>
    normalized === token || normalized.startsWith(`${token} `) || normalized.startsWith(`${token}\t`)
  );
}

export function itemInventoryGmailPlant(subject: string): ProductionSchedulePlant | null {
  const normalized = subject.normalize('NFC').trim();
  return ITEM_INVENTORY_GMAIL_SUBJECTS.find(({ token }) =>
    normalized === token || normalized.startsWith(`${token} `) || normalized.startsWith(`${token}\t`)
  )?.plant ?? null;
}

export function isItemInventoryGmailSubject(subject: string): boolean {
  return itemInventoryGmailPlant(subject) !== null;
}

export function isProcedureMaterialAppGmailSubject(subject: string): boolean {
  const normalized = subject.normalize('NFC').trim();
  return normalized === PROCEDURE_MATERIAL_APP_GMAIL_SUBJECT || normalized.startsWith(`${PROCEDURE_MATERIAL_APP_GMAIL_SUBJECT} `)
    || normalized.startsWith(`${PROCEDURE_MATERIAL_APP_GMAIL_SUBJECT}\t`);
}

/** The leading token owns the message; any following text is a material hint. */
export function isProcedureMaterialGmailSubject(subject: string): boolean {
  return isProcedureMaterialAppGmailSubject(subject) || subject.normalize('NFC').trim().startsWith(PROCEDURE_MATERIAL_GMAIL_SUBJECT_TOKENS[0]);
}

export function getProcedureMaterialSubjectHint(subject: string): string | null {
  if (!subject.normalize('NFC').trim().startsWith(PROCEDURE_MATERIAL_GMAIL_SUBJECT_TOKENS[0])) return null;
  return subject.normalize('NFC').trim().slice(PROCEDURE_MATERIAL_GMAIL_SUBJECT_TOKENS[0].length).trim() || null;
}
