import type { BackupConfig } from '../backup/backup-config.js';
import { ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS } from '../gmail/gmail-subject-reservation.policy.js';
import { extractEmailAddress } from '../gmail/gmail-from-address.js';

export const SENDAI_IMPORT_ERROR_PREFIX = '[仙台] ';
export const ITEM_INVENTORY_IMPORT_JOB_TYPE = 'ITEM_INVENTORY_GMAIL';
export const ITEM_INVENTORY_RETRY_DELAY_MS = 5 * 60 * 1000;
export const ITEM_INVENTORY_BATCH_LIMIT = 20;

export type ItemInventoryGmailIngestConfig = NonNullable<BackupConfig['itemInventoryGmailIngest']>;

export function escapeGmailQuotedSearchValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function buildItemInventoryGmailSearchQuery(
  config: Pick<ItemInventoryGmailIngestConfig, 'subjectTokens' | 'fromEmail'>
): string {
  const allowed = new Set<string>(ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS);
  const tokens = config.subjectTokens.filter((token) => allowed.has(token));
  // Existing schedules stored only the original token. They collect mail for both plants.
  const effective = !tokens.length || tokens.includes(ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS[0])
    ? ITEM_INVENTORY_GMAIL_SUBJECT_TOKENS : tokens;
  const subject = effective.map((token) => `subject:"${escapeGmailQuotedSearchValue(token)}"`).join(' OR ');
  const clauses = [`(${subject})`, 'in:inbox', 'is:unread'];
  if (config.fromEmail?.trim()) clauses.push(`from:${config.fromEmail.trim()}`);
  return clauses.join(' ');
}

export function extractEmail(from: string | undefined): string | undefined {
  return extractEmailAddress(from);
}
