import type { ProcedureKnowledgeCandidate, ProcedureMaterialDto, ProcedureWorkInstructionCandidate } from './procedure-material-types';

export type MaterialGroup<T> = { key: string; title: string; subtitle: string; items: T[] };
export type ShelfItem = ProcedureMaterialDto | ProcedureKnowledgeCandidate | ProcedureWorkInstructionCandidate;

export const shelfItemId = (item: ShelfItem) => 'id' in item ? item.id : item.candidateKey;

export const isMailPdfPage = (item: ProcedureMaterialDto) => item.kind === 'PHOTO' && item.origin === 'GMAIL'
  && (/:p\d+$/.test(item.gmailDedupeKey ?? '') || /\sp\d+\.jpg$/i.test(item.originalFileName ?? ''));

export function shelfCardKey(item: ShelfItem, singlePhoto: boolean): string {
  const individual = `item:${shelfItemId(item)}`;
  if (singlePhoto || ('kind' in item && item.kind !== 'PHOTO')) return individual;
  const sourceKey = 'id' in item ? item.gmailDedupeKey : item.candidateKey;
  const source = sourceKey?.match(/^(knowledge:.+):image:[^:]+$/)?.[1]
    ?? sourceKey?.match(/^(work-instruction:.+):\d+:image:[^:]+$/)?.[1];
  if (source) return source;
  if ('id' in item) {
    if (!isMailPdfPage(item) && (item.origin === 'GMAIL' || item.origin === 'APP') && item.gmailMessageId) {
      return `mail:${item.origin}:${item.gmailMessageId}`;
    }
  }
  return individual;
}

export function groupShelfCards<T extends ShelfItem>(items: T[], singlePhoto: boolean, hits?: Set<string>): T[][] {
  const cards = new Map<string, T[]>();
  for (const item of items) {
    const key = shelfCardKey(item, singlePhoto);
    if (hits && !hits.has(key)) continue;
    const card = cards.get(key) ?? [];
    card.push(item);
    cards.set(key, card);
  }
  return [...cards.values()].map((card) => card.sort((a, b) => {
    if ('assetId' in a && 'assetId' in b) return a.step - b.step;
    if ('id' in a && 'id' in b) {
      if (a.appRef && b.appRef) return a.appRef.photoIndex - b.appRef.photoIndex;
      if (a.workInstructionRef && b.workInstructionRef) return a.workInstructionRef.step - b.workInstructionRef.step;
    }
    return 0;
  }));
}

export function materialSource(material: ProcedureMaterialDto): string {
  return material.origin === 'APP' ? 'アプリ' : material.origin === 'WORK_INSTRUCTION' ? '加工' : material.origin === 'KNOWLEDGE' ? 'ナレッジ' : 'メール';
}

function dateRange(items: ProcedureMaterialDto[]): string {
  const newest = new Date(items[0].receivedAt);
  const oldest = new Date(items[items.length - 1].receivedAt);
  const date = (value: Date) => value.toLocaleString('ja-JP', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  if (oldest.getTime() === newest.getTime()) return date(newest);
  const sameDay = oldest.toDateString() === newest.toDateString();
  return `${date(oldest)}〜${sameDay ? newest.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) : date(newest)}`;
}

const newest = (items: ProcedureMaterialDto[]) => Math.max(...items.map((item) => Date.parse(item.receivedAt)));

export function groupMaterials(materials: ProcedureMaterialDto[], q = ''): MaterialGroup<ProcedureMaterialDto>[] {
  const groups = new Map<string, { title: string; items: ProcedureMaterialDto[] }>();
  const normalizeHint = (hint: string) => hint.normalize('NFKC').trim().replace(/\s+/g, ' ');
  const stripPartSuffix = (hint: string) => hint.replace(/\s+\S+\s*$/, (suffix) =>
    /^\s+\(p?\d+\/\d+\)\s*$/.test(suffix.normalize('NFKC')) ? '' : suffix);
  const query = normalizeHint(q).toLowerCase();
  for (const material of materials) {
    const normalizedHint = normalizeHint(material.subjectHint ?? '');
    const hint = stripPartSuffix(normalizedHint);
    const fileBase = (material.originalFileName ?? '').replace(/\.[^.]+$/, '').replace(/\s+p\d+\s*$/, '');
    const normalizedFileBase = normalizeHint(fileBase);
    const key = material.origin === 'APP' ? `app:${material.gmailMessageId ?? material.id}` : hint ? `hint:${hint}` : normalizedFileBase ? `file:${normalizedFileBase}` : '__no_hint__';
    const title = material.origin === 'APP' ? [material.category, material.note].filter(Boolean).join('・') || 'アプリの素材' : hint ? (hint === normalizedHint ? material.subjectHint! : stripPartSuffix(material.subjectHint!)) : normalizedFileBase ? fileBase : 'ヒントなし';
    const group = groups.get(key) ?? { title, items: [] };
    group.items.push(material);
    groups.set(key, group);
  }
  return [...groups].filter(([, { title }]) => !query || normalizeHint(title).toLowerCase().includes(query)).map(([key, { title, items }]) => {
    type Unit = { items: { material: ProcedureMaterialDto; number: number }[]; receivedAt: number };
    const units: Unit[] = [];
    const sequences = new Map<string, Unit>();
    for (const material of items) {
      const match = material.gmailDedupeKey?.match(/^(.+):p?(\d+)$/);
      const parent = material.kind === 'PDF' ? material.gmailDedupeKey : match?.[1];
      const number = material.kind === 'PDF' ? 0 : match ? Number(match[2]) : 0;
      const receivedAt = Date.parse(material.receivedAt);
      let unit = parent ? sequences.get(parent) : undefined;
      if (!unit) {
        unit = { items: [], receivedAt };
        units.push(unit);
        if (parent) sequences.set(parent, unit);
      }
      unit.items.push({ material, number });
      unit.receivedAt = Math.max(unit.receivedAt, receivedAt);
    }
    units.sort((a, b) => b.receivedAt - a.receivedAt);
    const sortedItems = units.flatMap((unit) => unit.items.sort((a, b) => a.number - b.number).map(({ material }) => material));
    if (sortedItems[0].origin === 'APP') sortedItems.sort((a, b) => (a.appRef?.photoIndex ?? 0) - (b.appRef?.photoIndex ?? 0));
    const sources = new Set(sortedItems.map(materialSource));
    const byReceipt = [...items].sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt));
    const appDetail = sortedItems[0].origin === 'APP' ? [sortedItems[0].location, sortedItems[0].employeeName || sortedItems[0].nameId].filter(Boolean).join(' · ') : '';
    return { key, title, subtitle: `${appDetail ? `${appDetail} · ` : ''}${materialSource(sortedItems[0])}${sources.size > 1 ? ' ほか' : ''} · ${dateRange(byReceipt)}`, items: sortedItems };
  }).sort((a, b) => a.key === '__no_hint__' ? 1 : b.key === '__no_hint__' ? -1 : newest(b.items) - newest(a.items));
}

export function groupWorkInstructionCandidates(candidates: ProcedureWorkInstructionCandidate[], q = ''): MaterialGroup<ProcedureWorkInstructionCandidate>[] {
  const groups = new Map<string, ProcedureWorkInstructionCandidate[]>();
  const query = q.normalize('NFKC').trim().toLowerCase();
  for (const candidate of candidates) {
    if (query && ![candidate.partNumber, candidate.shootingTarget].some((value) => value.normalize('NFKC').toLowerCase().includes(query))) continue;
    const items = groups.get(candidate.partNumber) ?? [];
    items.push(candidate);
    groups.set(candidate.partNumber, items);
  }
  return [...groups].map(([title, items]) => {
    items.sort((a, b) => a.shootingTarget.localeCompare(b.shootingTarget, 'ja') || a.step - b.step);
    const steps = items.map((item) => item.step);
    return { key: title, title, subtitle: `撮影対象 ${new Set(items.map((item) => item.shootingTarget)).size} · 手順 ${Math.min(...steps)}〜${Math.max(...steps)}`, items };
  });
}
