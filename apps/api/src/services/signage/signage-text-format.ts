import { env } from '../../config/env.js';

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatBorrowedAt(isoDate?: string | null): string | null {
  if (!isoDate) {
    return null;
  }
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  // 日本時間（JST）でフォーマット
  const formatter = new Intl.DateTimeFormat('ja-JP', {
    timeZone: env.SIGNAGE_TIMEZONE,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = formatter.formatToParts(date);
  const month = parts.find(p => p.type === 'month')?.value ?? '';
  const day = parts.find(p => p.type === 'day')?.value ?? '';
  const hour = parts.find(p => p.type === 'hour')?.value ?? '';
  const minute = parts.find(p => p.type === 'minute')?.value ?? '';
  return `${month}/${day} ${hour}:${minute}`;
}

export function isOver12Hours(isoDate?: string | null): boolean {
  if (!isoDate) {
    return false;
  }
  const borrowedDate = new Date(isoDate);
  if (Number.isNaN(borrowedDate.getTime())) {
    return false;
  }
  // 現在時刻との差分を計算（UTC時刻で計算してから時間差を算出）
  const now = new Date();
  const diffMs = now.getTime() - borrowedDate.getTime();
  const diffHours = diffMs / (1000 * 60 * 60);
  return diffHours > 12;
}
