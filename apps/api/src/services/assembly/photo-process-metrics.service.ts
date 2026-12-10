import { z } from 'zod';

import { DAY_MS, JST_OFFSET_MS, toJstDate } from '../../lib/jst-date.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';

import {
  photoProcessSplit, readPhotoProcessConfirmation,
  scorePhotoProcess, summarizePhotoProcessScores,
} from './photo-process-evaluation.js';
import { photoProcessAdoptionSchema } from './photo-process-learning.js';
import { median } from './procedure-layout.js';

const weekMs = 7 * DAY_MS;
const weeksToShow = 12;
const count = z.number().int().nonnegative();
const correctionsSchema = z.object({
  badgeConfusions: z.array(z.object({ count })),
  valueEdits: z.array(z.unknown()),
  textEdits: count,
});
const metricsSnapshotSchema = z.object({
  corrections: correctionsSchema,
  adoption: photoProcessAdoptionSchema.nullable(),
  documentEdits: z.object({ removedPhotos: count, editedTexts: count, addedPhotos: count }),
});

export async function readPhotoProcessMetrics(now = new Date()) {
  const today = toJstDate(now);
  const monday = today.getTime() - ((today.getUTCDay() + 6) % 7) * DAY_MS;
  const firstMonday = monday - (weeksToShow - 1) * weekMs;
  const start = firstMonday - JST_OFFSET_MS;
  const [confirmations, snapshots] = await Promise.all([
    prisma.photoProcessConfirmation.findMany({
      where: { confirmedAt: { gte: new Date(start), lte: now } },
      select: {
        id: true, confirmedAt: true, elapsedSeconds: true, badgeId: true, values: true, text: true, aiSuggestion: true,
        annotation: { select: { sha256: true, shootingTarget: true } },
      },
    }),
    prisma.photoProcessLearningSnapshot.findMany({
      orderBy: { date: 'desc' }, take: 30, select: { id: true, date: true, corrections: true, adoption: true, documentEdits: true },
    }),
  ]);
  const buckets = Array.from({ length: weeksToShow }, () => ({
    elapsed: [] as number[],
    assisted: [] as (ReturnType<typeof scorePhotoProcess> & { elapsedSeconds: number })[],
  }));
  for (const row of confirmations) {
    const parsed = readPhotoProcessConfirmation(row);
    if (!parsed) continue;
    const week = buckets[Math.floor((row.confirmedAt.getTime() - start) / weekMs)];
    week.elapsed.push(row.elapsedSeconds);
    if (photoProcessSplit(row.annotation.sha256, row.annotation.shootingTarget) !== 'improvement') continue;
    const { aiSuggestion: ai } = parsed;
    if (!ai) continue;
    // The editor saves blank fields. Empty fields and omitted fields display the same value.
    const values = parsed.values.filter(({ value }) => value.trim());
    const score = scorePhotoProcess({ ...row, values }, { ...ai, values: ai.values.filter(({ value }) => value.trim()) });
    week.assisted.push({ ...score, elapsedSeconds: row.elapsedSeconds });
  }

  return {
    weeks: buckets.map(({ elapsed, assisted }, index) => {
      const scores = summarizePhotoProcessScores(assisted);
      return {
        weekStart: new Date(firstMonday + index * weekMs).toISOString().slice(0, 10),
        confirmations: elapsed.length,
        medianElapsedSeconds: elapsed.length ? median(elapsed) : null,
        assistedConfirmations: scores.cases,
        keptRate: scores.keptRate,
        keptIgnoringTextRate: scores.keptIgnoringTextRate,
      };
    }),
    latestSnapshot: readMetricsSnapshot(snapshots),
  };
}

function readMetricsSnapshot(snapshots: readonly {
  id: string; date: Date; corrections: unknown; adoption: unknown; documentEdits: unknown;
}[]) {
  for (const snapshot of snapshots) {
    const parsed = metricsSnapshotSchema.safeParse(snapshot);
    if (!parsed.success) {
      logger.warn({ snapshotId: snapshot.id }, 'invalid_photo_process_metrics_snapshot');
      continue;
    }
    const { corrections, adoption, documentEdits } = parsed.data;
    return {
      date: snapshot.date.toISOString().slice(0, 10),
      corrections: {
        badgeEdits: corrections.badgeConfusions.reduce((total, entry) => total + entry.count, 0),
        valueEdits: corrections.valueEdits.length,
        textEdits: corrections.textEdits,
      },
      adopted: adoption?.adopted ?? null,
      documentEdits,
    };
  }
  return null;
}
