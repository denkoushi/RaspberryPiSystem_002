import type { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { getSpeechHintWords, SPEECH_CHAT_CONTEXT } from './procedure-speech-hints.js';
import { buildReadingIndex, type ReadingIndex } from './procedure-speech-reading.js';

type Db = typeof prisma;
const sources = [
  (db: Db) => db.employee.findMany({ distinct: ['section'], select: { section: true } }),
  (db: Db) => db.employee.findMany({ distinct: ['department'], select: { department: true } }),
  (db: Db) => db.machine.findMany({ distinct: ['name'], select: { name: true } }),
  (db: Db) => db.machine.findMany({ distinct: ['shortName'], select: { shortName: true } }),
  (db: Db) => db.machine.findMany({ distinct: ['processClassification'], select: { processClassification: true } }),
  (db: Db) => db.productionScheduleResourceMaster.findMany({ distinct: ['resourceName'], select: { resourceName: true } }),
  (db: Db) => db.productionSchedulePartNameLookup.findMany({ distinct: ['partName'], select: { partName: true } }),
  (db: Db) => db.productionScheduleProcessingTypeOption.findMany({ distinct: ['label'], select: { label: true } }),
  (db: Db) => db.site.findMany({ distinct: ['displayName'], select: { displayName: true } })
];

export function addSpeechVocabulary(words: Set<string>, value: string | null) {
  if (!value) return;
  for (const word of value.normalize('NFKC').split(/[\s\p{Ps}\p{Pe}・/,、]+/u)) {
    const length = [...word].length;
    if (length >= 2 && length <= 20) words.add(word);
    if (words.size >= 50_000) break;
  }
}

export async function readSpeechVocabulary(db: Db) {
  const words = new Set<string>();
  getSpeechHintWords(SPEECH_CHAT_CONTEXT).forEach(word => addSpeechVocabulary(words, word));
  for (const [i, source] of sources.entries()) {
    // One failing table must not drop the rest (or the fixed hint words).
    let rows: Record<string, string | null>[];
    try { rows = await source(db); } catch (error) {
      logger.warn({ source: i, err: error instanceof Error ? error.name : 'unknown' }, 'assembly_procedure_speech_vocabulary_source_failed');
      continue;
    }
    for (const row of rows) {
      addSpeechVocabulary(words, Object.values(row)[0]);
      if (words.size >= 50_000) return words;
    }
  }
  return words;
}

const VOCABULARY_REFRESH_MS = 24 * 60 * 60 * 1000;
let current: ReadingIndex | undefined;
export const getSpeechIndex = () => current;

export async function refreshSpeechVocabulary(load: () => Promise<Set<string>>, db?: Db) {
  const started = performance.now();
  const rssBeforeMb = Math.round(process.memoryUsage().rss / 1e6);
  try {
    const words = await load();
    const questions: string[] = [];
    if (db) {
      try {
        const turns = await db.procedureSpeechVoiceTurn.findMany({
          orderBy: { createdAt: 'desc' }, take: 256,
          select: { id: true, previousTurnId: true, questionText: true, alternatives: true, homophoneRephrase: true }
        });
        // 新しい言い直しを優先し、訂正された側の採点は数えない。候補なしは照合成功の印が必須。
        const corrected = new Set<string>();
        for (const t of turns) {
          const a = t.alternatives;
          if (!a || typeof a !== 'object') continue;
          const scored = !Array.isArray(a) && typeof a.llmText === 'string' ? a.llmText : undefined;
          const matched = Array.isArray(a) ? a.length > 0 : a.matched === true || !!scored;
          if (t.homophoneRephrase && matched && t.previousTurnId) corrected.add(t.previousTurnId);
          if (corrected.has(t.id)) continue;
          const confirmed = t.homophoneRephrase && matched ? t.questionText : scored;
          if (confirmed) questions.push(confirmed.slice(0, 160));
        }
      } catch {
        logger.warn({ source: 'voiceTurns' }, 'assembly_procedure_speech_vocabulary_source_failed');
      }
    }
    current = await buildReadingIndex(words, questions);
    // 子プロセス終了後、API に残る表の分を比較する。
    logger.info({ wordCount: words.size, readingCount: current.readings.size, buildMs: Math.round(performance.now() - started), rssBeforeMb, rssAfterMb: Math.round(process.memoryUsage().rss / 1e6) }, 'assembly_procedure_speech_vocabulary_built');
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message.slice(0, 1280) : 'unknown', buildMs: Math.round(performance.now() - started) }, 'assembly_procedure_speech_vocabulary_failed');
  }
}

export function startSpeechVocabulary(db: Db) {
  const refresh = () => refreshSpeechVocabulary(() => readSpeechVocabulary(db), db);
  void refresh();
  const timer = setInterval(refresh, VOCABULARY_REFRESH_MS);
  timer.unref();
  return () => clearInterval(timer);
}
