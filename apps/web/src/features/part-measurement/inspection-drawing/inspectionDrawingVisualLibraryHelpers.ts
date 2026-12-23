import { getPartMeasurementVisualTemplate } from '../../../api/client';

import type { PartMeasurementVisualTemplateDto } from '../types';

export function defaultVisualNameFromFileName(fileName: string): string {
  const stem = fileName.replace(/\.[^.]+$/, '').trim();
  return stem.length > 0 ? stem : '図面テンプレート';
}

/** 図面名「品番 品名」を最初の空白（半角・全角）で品番と品名に分ける。空白が無ければ全体を品番として返す。 */
export function splitVisualNameIntoPartNumberAndName(name: string): { partNumber: string; partName: string } {
  const trimmed = name.trim();
  const match = /^(\S+)[\s\u3000]+(.+)$/u.exec(trimmed);
  return match ? { partNumber: match[1], partName: match[2] } : { partNumber: trimmed, partName: '' };
}

// 行ごとに作ると遅い端末で効くので、1つを使い回す。
const timestampFormat = new Intl.DateTimeFormat('ja-JP', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit'
});

export function formatVisualLibraryTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return timestampFormat.format(date);
}

export async function resolveVisualTemplateById(
  visualTemplateId: string,
  clientKey?: string
): Promise<PartMeasurementVisualTemplateDto | null> {
  const id = visualTemplateId.trim();
  if (!id) return null;
  return getPartMeasurementVisualTemplate(id, clientKey);
}
