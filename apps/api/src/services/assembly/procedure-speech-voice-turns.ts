import { logger } from '../../lib/logger.js';
import { prisma as defaultPrisma } from '../../lib/prisma.js';
import { getSpeechHintWords } from './procedure-speech-hints.js';
import { PROCEDURE_SPEECH_HOMOPHONES } from './procedure-speech-homophones.generated.js';
import { resolveDomainHomophones } from './procedure-speech-homophones.js';

const PREVIOUS_TURN_WINDOW_MS = 120_000;

type Alternative = { text: string; replacements: { from: string; to: string }[] };

type VoiceTurnPrisma = {
  procedureSpeechVoiceTurn: {
    findFirst(args: { where: { consultationId: string }; orderBy: { createdAt: 'desc' } }): Promise<{ id: string; questionText: string; createdAt: Date } | null>;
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
  const resolved = resolveDomainHomophones(text, PROCEDURE_SPEECH_HOMOPHONES['grinding-chat'].entries, getSpeechHintWords('grinding-chat'));
  return normalize(resolved.text);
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
    const previous = await db.procedureSpeechVoiceTurn.findFirst({ where: { consultationId: input.consultationId }, orderBy: { createdAt: 'desc' } });
    const gap = previous ? at.getTime() - previous.createdAt.getTime() : null;
    const linked = previous && gap !== null && gap >= 0 && gap <= PREVIOUS_TURN_WINDOW_MS ? previous : null;
    const similarity = linked ? Math.round(dice(normalize(linked.questionText), normalize(input.message)) * 100) / 100 : null;
    const homophoneRephrase = linked ? isHomophoneRephrase(linked.questionText, input.message) : false;
    await db.procedureSpeechVoiceTurn.create({
      data: {
        consultationId: input.consultationId,
        questionText: input.message,
        alternatives: input.speechAlternatives ?? undefined,
        previousTurnId: linked?.id ?? null,
        gapMs: linked ? gap : null,
        similarity,
        homophoneRephrase,
        createdAt: at
      }
    });
    logger.info({ previousTurnId: linked?.id ?? null, gapMs: linked ? gap : null, similarity, homophoneRephrase }, 'assembly_procedure_speech_voice_turn_recorded');
  } catch (error) {
    logger.warn({ reason: error instanceof Error ? error.message : String(error) }, 'assembly_procedure_speech_voice_turn_record_failed');
  }
}
