import { createHash } from 'node:crypto';
import { extractJsonObject } from '../../lib/llm-json.js';

export type Split = 'improve' | 'holdout';

export function feedbackSplit(revisionRootId: string): Split {
  return createHash('sha256').update(revisionRootId).digest()[0]! < 128 ? 'improve' : 'holdout';
}

export function selectFeedbackCases<T extends { id: string; revisionRootId: string; latest: Date }>(candidates: T[], limit: number) {
  if (limit < 2) return [];
  const sorted = [...candidates].sort((a, b) => a.latest.getTime() - b.latest.getTime() || a.id.localeCompare(b.id));
  const selected = sorted.slice(0, limit);
  if (!selected.length) return [];
  const firstSplit = feedbackSplit(selected[0]!.revisionRootId);
  const other = sorted.find(row => feedbackSplit(row.revisionRootId) !== firstSplit);
  if (!other) return [];
  if (!selected.includes(other)) selected[selected.length - 1] = other;
  return selected;
}

/** 選ばれなかった候補の評価を次回に残す位置。最古が同時刻で並ぶときは、止まらないよう最古まで進める。 */
export function feedbackRatedThrough<T extends { latest: Date }>(candidates: T[], selected: T[]) {
  const limit = Math.min(...candidates.filter(row => !selected.includes(row)).map(row => row.latest.getTime()));
  const times = selected.map(row => row.latest.getTime());
  return new Date(Math.max(Math.min(...times), ...times.filter(time => time < limit)));
}

export function parseAdditions(raw: string, knowledge: string, redact: (text: string) => string) {
  const value = extractJsonObject(raw)?.additions;
  if (!Array.isArray(value)) return [];
  const normalize = (line: string) => line.normalize('NFKC').replace(/\s+/gu, '').replace(/[。.!！?？]+$/u, '');
  const existing = normalize(knowledge);
  const seen = new Set<string>();
  const additions: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if ([...text].length > 120) continue;
    const addition = redact(text);
    const key = normalize(addition);
    if (!key || /[\r\n]/u.test(addition) || [...addition].length > 120 || existing.includes(key) || seen.has(key)) continue;
    seen.add(key);
    additions.push(addition);
    if (additions.length === 3) break;
  }
  return additions;
}

export function parseMatchedItems(raw: string, count: number): Set<number> | null {
  const matched = extractJsonObject(raw)?.matched;
  if (!Array.isArray(matched)) return null;
  return new Set(matched.filter((value): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= count));
}

type Judgement = { verdict: 'miss' | 'useful'; before: boolean; after: boolean };
type Counts = { count: number; before: number; after: number };
type Score = Record<Split, Record<Judgement['verdict'], Counts>>;

export function scoreFeedbackCases(cases: { split: Split; judgement: Judgement[] }[]) {
  const counts = (): Counts => ({ count: 0, before: 0, after: 0 });
  const score: Score = { improve: { miss: counts(), useful: counts() }, holdout: { miss: counts(), useful: counts() } };
  for (const { split, judgement } of cases) {
    for (const item of judgement) {
      const tally = score[split][item.verdict];
      tally.count++;
      tally.before += Number(item.before);
      tally.after += Number(item.after);
    }
  }
  return score;
}

export function isBetterFeedback({ improve, holdout }: Score) {
  const change = ({ before, after }: Counts) => after - before;
  return change(improve.miss) + change(holdout.miss) < 0
    && change(improve.useful) + change(holdout.useful) >= 0
    && change(holdout.miss) <= 0 && change(holdout.useful) >= 0;
}
