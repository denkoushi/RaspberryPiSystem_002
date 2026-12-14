import { logger } from '../../lib/logger.js';
import { prisma as defaultPrisma } from '../../lib/prisma.js';
import { matchReadings } from './procedure-speech-reading.js';
import { getSpeechIndex } from './procedure-speech-vocabulary.js';

const PREVIOUS_TURN_WINDOW_MS = 120_000;

export type Alternative = { text: string; replacements: { from: string; to: string }[] };

// Android は文字起こしの ID を返さない。質問と候補が完全一致する直近の1件だけを結ぶ。
// 同一内容が並行して届いた場合は、別のターンに採点を付けずに捨てる。
type Decision = { voiceTurnId: string; score?: Promise<string | undefined> };
const pending = new Map<string, { decision: Decision | null }>();
const turnKey = (text: string, alternatives: Alternative[] = []) => JSON.stringify([text, alternatives]);

export function rememberSpeechDecision(text: string, alternatives: Alternative[] | undefined, decision: Decision | null) {
  const key = turnKey(text, alternatives);
  const existing = pending.get(key);
  if (existing) {
    existing.decision = null;
    return;
  }
  if (!decision || pending.size >= 256) return;
  const entry = { decision };
  pending.set(key, entry);
  setTimeout(() => {
    if (pending.get(key) === entry) pending.delete(key);
  }, 30_000).unref();
}

type VoiceTurnPrisma = {
  procedureSpeechVoiceTurn: {
    findFirst(args: { where: { consultationId: string }; orderBy: { createdAt: 'desc' } }): Promise<{ id: string; questionText: string; createdAt: Date } | null>;
    update(args: { where: { id: string }; data: Record<string, unknown> }): Promise<unknown>;
    create(args: { data: Record<string, unknown> }): Promise<unknown>;
  };
};

function normalize(text: string): string {
  // 数字の間の小数点は残す(「1.5」と「15」は別の値)。
  return text.normalize('NFKC').replace(/[\s、。，,?？!！]|(?<!\d)\.|\.(?!\d)/g, '');
}

function bigrams(text: string): string[] {
  const chars = [...text];
  return chars.length < 2 ? chars : chars.slice(1).map((c, i) => chars[i] + c);
}

function dice(a: string, b: string): number {
  const x = bigrams(a);
  const y = bigrams(b);
  if (x.length === 0 || y.length === 0) return a === b ? 1 : 0;
  const counts = new Map<string, number>();
  for (const g of x) counts.set(g, (counts.get(g) ?? 0) + 1);
  let common = 0;
  for (const g of y) {
    const n = counts.get(g) ?? 0;
    if (n > 0) { common++; counts.set(g, n - 1); }
  }
  return (2 * common) / (x.length + y.length);
}

function unifyHomophones(text: string): string {
  const index = getSpeechIndex();
  if (!index) return normalize(text);
  const match = matchReadings(text, index, true);
  return normalize(match.render(match.pairs));
}

/** True when the two questions differ only in same-reading words (a mishearing that was asked again). */
export function isHomophoneRephrase(prev: string, next: string): boolean {
  return normalize(prev) !== normalize(next) && unifyHomophones(prev) === unifyHomophones(next);
}

export async function recordVoiceQuestionTurn(
  input: { consultationId: string; message: string; askedAt?: Date; speechAlternatives?: Alternative[] },
  deps: { prisma?: VoiceTurnPrisma; now?: () => Date } = {}
): Promise<void> {
  try {
    const db = deps.prisma ?? (defaultPrisma as unknown as VoiceTurnPrisma);
    const at = input.askedAt ?? (deps.now ?? (() => new Date()))();
    const key = turnKey(input.message, input.speechAlternatives);
    const decision = pending.get(key)?.decision;
    if (decision) pending.delete(key);
    const previous = await db.procedureSpeechVoiceTurn.findFirst({ where: { consultationId: input.consultationId }, orderBy: { createdAt: 'desc' } });
    const gap = previous ? at.getTime() - previous.createdAt.getTime() : null;
    const linked = previous && gap !== null && gap >= 0 && gap <= PREVIOUS_TURN_WINDOW_MS ? previous : null;
    const similarity = linked ? Math.round(dice(normalize(linked.questionText), normalize(input.message)) * 100) / 100 : null;
    const homophoneRephrase = linked ? isHomophoneRephrase(linked.questionText, input.message) : false;
    await db.procedureSpeechVoiceTurn.create({
      data: {
        ...(decision && { id: decision.voiceTurnId }),
        consultationId: input.consultationId,
        questionText: input.message,
        alternatives: homophoneRephrase && decision && !input.speechAlternatives?.length
          ? { matched: true, candidates: [] } : input.speechAlternatives,
        previousTurnId: linked?.id ?? null,
        gapMs: linked ? gap : null,
        similarity,
        homophoneRephrase,
        createdAt: at
      }
    });
    logger.info({ voiceTurnId: decision?.voiceTurnId, previousTurnId: linked?.id ?? null, gapMs: linked ? gap : null, similarity, homophoneRephrase }, 'assembly_procedure_speech_voice_turn_recorded');
    // 先に質問を残して次の言い直しに備える。採点は先着・後着のどちらでも同じ行に保存。
    if (decision?.score && input.speechAlternatives?.length) {
      const llmText = await decision.score;
      if (llmText) await db.procedureSpeechVoiceTurn.update({
        where: { id: decision.voiceTurnId },
        data: { alternatives: { candidates: input.speechAlternatives, llmText } }
      });
    }
  } catch (error) {
    logger.warn({ reason: error instanceof Error ? error.message : String(error) }, 'assembly_procedure_speech_voice_turn_record_failed');
  }
}
