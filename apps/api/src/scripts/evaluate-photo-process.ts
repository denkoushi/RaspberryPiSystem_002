/**
 * 確定履歴から写真の工程付けを採点する。DB は読み取り専用。
 * 使用方法: pnpm --filter @raspi-system/api exec tsx src/scripts/evaluate-photo-process.ts [--generate]
 */
import {
  emptyPhotoProcessBaseline,
  evaluatePhotoProcessProcedureSteps,
  loadPhotoProcessGoldWithSource,
  photoProcessTemplateBaseline,
  scorePhotoProcess,
  summarizePhotoProcessEvaluation,
  summarizePhotoProcessScores,
  type PhotoProcessAiSuggestion,
} from '../services/assembly/photo-process-evaluation.js';

function evaluateSplit(
  gold: Awaited<ReturnType<typeof loadPhotoProcessGoldWithSource>>,
  template: ReturnType<typeof photoProcessTemplateBaseline>,
  generated?: ReadonlyMap<string, PhotoProcessAiSuggestion | null>,
) {
  const candidates = gold.map((expected) => generated ? generated.get(expected.annotationKey) ?? null : expected.aiSuggestion);
  const cases = gold.map((expected, index) => ({
    candidate: scorePhotoProcess(expected, candidates[index]),
    emptyBaseline: scorePhotoProcess(expected, emptyPhotoProcessBaseline),
    templateBaseline: scorePhotoProcess(expected, template?.forTarget(expected.source.shootingTarget) ?? null),
    elapsedSeconds: expected.elapsedSeconds,
  }));
  // Generated runs score every case (a failed generation counts against it). Recorded runs score only
  // confirmations where a suggestion was shown, so human-only confirmations do not dilute the AI score.
  const scored = generated ? cases : cases.filter((_, index) => gold[index].aiSuggestion !== null);
  const summarize = (kind: 'candidate' | 'emptyBaseline' | 'templateBaseline', rows = cases) =>
    summarizePhotoProcessScores(rows.map((row) => ({ ...row[kind], elapsedSeconds: row.elapsedSeconds })));
  const compare = (baseline: 'emptyBaseline' | 'templateBaseline') =>
    summarizePhotoProcessEvaluation(scored.map((row) => ({ baseline: row[baseline], candidate: row.candidate })));

  return {
    ...(generated ? {
      generatedSuggestionCount: candidates.filter((candidate) => candidate !== null).length,
      generationFailedCount: candidates.filter((candidate) => candidate === null).length,
      models: [...new Set(candidates.flatMap((candidate) => candidate ? [candidate.generator.model] : []))],
      generatedSuggestion: summarize('candidate'),
    } : {
      recordedAiSuggestionCount: scored.length,
      recordedAiSuggestion: summarize('candidate', scored),
    }),
    promptVersions: [...new Set(candidates.flatMap((candidate) => candidate ? [candidate.generator.promptVersion] : []))],
    emptyBaseline: summarize('emptyBaseline'),
    templateBaseline: summarize('templateBaseline'),
    comparedToEmpty: compare('emptyBaseline'),
    comparedToTemplate: compare('templateBaseline'),
  };
}

const { logger } = await import('../lib/logger.js');
logger.level = 'silent';
const { prisma } = await import('../lib/prisma.js');
try {
  const gold = await loadPhotoProcessGoldWithSource(prisma);
  const badges = await prisma.processBadge.findMany({ select: { id: true, name: true } });
  const template = photoProcessTemplateBaseline(gold, new Map(badges.map(({ id, name }) => [id, name])));
  let generated: Map<string, PhotoProcessAiSuggestion | null> | undefined;
  if (process.argv.includes('--generate')) {
    const { PhotoProcessSuggestionService } = await import('../services/assembly/photo-process-suggestion.service.js');
    const suggestions = await new PhotoProcessSuggestionService(prisma).generateForEvaluation(gold.map(({ source }) => source));
    generated = new Map(gold.map(({ annotationKey }, index) => [annotationKey, suggestions[index]]));
  }
  console.log(JSON.stringify({
    templateBadgeId: template?.badgeId ?? null,
    improvement: evaluateSplit(gold.filter(({ split }) => split === 'improvement'), template, generated),
    holdout: evaluateSplit(gold.filter(({ split }) => split === 'holdout'), template, generated),
    stepOmissions: await evaluatePhotoProcessProcedureSteps(prisma),
  }));
} finally {
  await prisma.$disconnect();
}
