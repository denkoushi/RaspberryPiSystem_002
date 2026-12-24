import { normalizeMachineName } from '../productionSchedule/machineName';

import type { HaizenOverviewRow } from '../../../api/domains/mobile-placement';

export const searchKinds = { machineName: '機種名', fhincd: '品番', fseiban: '製番' } as const;
export type HaizenSearchKind = keyof typeof searchKinds;
export type HaizenSearch = { kind: HaizenSearchKind; text: string };

export function normalizeHaizenSearch(value: string): string {
  return value.normalize('NFKC').toUpperCase().replace(/[\s\-‐‑‒–—―−]/g, '');
}

export function searchValue(row: HaizenOverviewRow, kind: HaizenSearchKind): string {
  return kind === 'machineName' ? normalizeMachineName(row.machineName, { maxChars: Infinity }) : row[kind] ?? '';
}

/** 配置済みの行を見分けるキー(同じ id でも source が違えば別の行)。 */
export function haizenRowKey(row: Pick<HaizenOverviewRow, 'source' | 'id'>): string {
  return `${row.source}:${row.id}`;
}

export const isHaizenRowHit = (hitIds: ReadonlySet<string>, row: Pick<HaizenOverviewRow, 'source' | 'id'>): boolean => hitIds.has(haizenRowKey(row));

export function matchesHaizenSearch(row: HaizenOverviewRow, query: HaizenSearch): boolean {
  const needle = normalizeHaizenSearch(query.text);
  return needle.length > 0 && normalizeHaizenSearch(searchValue(row, query.kind)).includes(needle);
}

export function parseHaizenSpeech(speech: string, rows: HaizenOverviewRow[]): HaizenSearch | null {
  const text = speech.normalize('NFKC').trim().replace(/[。．.!！?？]+$/, '').trim();
  const prefix = /^(機種名|機種|品番|製番)\s*[:：]?\s*(.*)$/.exec(text);
  if (prefix) {
    const kind = prefix[1].startsWith('機種') ? 'machineName' : prefix[1] === '品番' ? 'fhincd' : 'fseiban';
    return normalizeHaizenSearch(prefix[2]) ? { kind, text: prefix[2] } : null;
  }
  for (const kind of ['fseiban', 'fhincd', 'machineName'] as const) {
    if (rows.some(row => matchesHaizenSearch(row, { kind, text }))) return { kind, text };
  }
  return null;
}

export function timeSincePlaced(updatedAt: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(updatedAt)) / 60_000));
  if (minutes < 60) return `${minutes}分前`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}時間前`;
  return `${Math.floor(minutes / 1440)}日前`;
}

// toLocale*String は呼ぶたびに書式を作り直して遅いので、同じ書式を1つ作って使い回す(出力は同じ)。
const clockFormat = new Intl.DateTimeFormat('ja-JP', { hour: '2-digit', minute: '2-digit', hour12: false });
const monthDayFormat = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric' });

// 不正な日時は toLocale*String と同じく 'Invalid Date' にする(format は例外を投げるため)。
const formatDate = (format: Intl.DateTimeFormat, date: Date) => (Number.isNaN(date.getTime()) ? 'Invalid Date' : format.format(date));

export function formatHaizenClock(value: number | string): string {
  return formatDate(clockFormat, new Date(value));
}

export function formatHaizenPlacedAt(value: string): string {
  const date = new Date(value);
  return `${formatDate(monthDayFormat, date)} ${formatDate(clockFormat, date)}`;
}
