/**
 * 確定履歴から写真の工程付けを採点する。DB は読み取り専用。
 * 使用方法: pnpm --filter @raspi-system/api exec tsx src/scripts/evaluate-photo-process.ts
 */
import {
  emptyPhotoProcessBaseline,
  loadPhotoProcessGold,
  photoProcessTemplateBaseline,
  scorePhotoProcess,
  summarizePhotoProcessEvaluation,
  summarizePhotoProcessScores,
  type PhotoProcessGold,
  type PhotoProcessSuggestionLike,
} from '../services/assembly/photo-process-evaluation.js';

function evaluateSplit(gold: PhotoProcessGold[], template: PhotoProcessSuggestionLike | null) {
  const cases = gold.map((expected) => ({
    recordedAiSuggestion: scorePhotoProcess(expected, expected.aiSuggestion),
    emptyBaseline: scorePhotoProcess(expected, emptyPhotoProcessBaseline),
    templateBaseline: scorePhotoProcess(expected, template),
    elapsedSeconds: expected.elapsedSeconds,
  }));
  // Score AI only where a suggestion was shown, so human-only confirmations do not dilute it.
  const assisted = cases.filter((_, index) => gold[index].aiSuggestion !== null);
  const summarize = (kind: 'recordedAiSuggestion' | 'emptyBaseline' | 'templateBaseline', rows = cases) =>
    summarizePhotoProcessScores(rows.map((row) => ({ ...row[kind], elapsedSeconds: row.elapsedSeconds })));
  const compare = (baseline: 'emptyBaseline' | 'templateBaseline') =>
    summarizePhotoProcessEvaluation(assisted.map((row) => ({ baseline: row[baseline], candidate: row.recordedAiSuggestion })));

  return {
    recordedAiSuggestionCount: gold.filter(({ aiSuggestion }) => aiSuggestion !== null).length,
    recordedAiSuggestion: summarize('recordedAiSuggestion', assisted),
    emptyBaseline: summarize('emptyBaseline'),
    templateBaseline: summarize('templateBaseline'),
    comparedToEmpty: compare('emptyBaseline'),
    comparedToTemplate: compare('templateBaseline'),
    stepOmissions: null, // Ordered steps first become available in M4.
  };
}

const { logger } = await import('../lib/logger.js');
logger.level = 'silent';
const { prisma } = await import('../lib/prisma.js');
try {
  const gold = await loadPhotoProcessGold(prisma);
  const template = photoProcessTemplateBaseline(gold);
  console.log(JSON.stringify({
    templateBadgeId: template?.badgeId ?? null,
    improvement: evaluateSplit(gold.filter(({ split }) => split === 'improvement'), template),
    holdout: evaluateSplit(gold.filter(({ split }) => split === 'holdout'), template),
  }));
} finally {
  await prisma.$disconnect();
}
