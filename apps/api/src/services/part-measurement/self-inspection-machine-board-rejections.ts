import type { Prisma } from '@prisma/client';
import { isValueWithinTolerance } from './self-inspection/shared.js';

export const machineBoardInspectorEntrySelect = {
  entryIndex: true,
  values: {
    select: {
      templateItemId: true,
      inspectorValue: true,
      inspectorJudgementResult: true,
      templateItem: { select: { lowerLimit: true, upperLimit: true, depthMode: true } },
    },
  },
} satisfies Prisma.SelfInspectionInspectorEntrySelect;

export type MachineBoardInspectorEntry = Prisma.SelfInspectionInspectorEntryGetPayload<{
  select: typeof machineBoardInspectorEntrySelect;
}>;

export function countMachineBoardRejections(
  confirmedEntries: ReadonlyArray<{
    entryIndex: number;
    values: Array<{ templateItemId: string; finalReviewStatus: string | null }>;
  }>,
  inspectorEntries: readonly MachineBoardInspectorEntry[]
): number {
  const rejectedPoints = new Set<string>();
  for (const { entryIndex, values } of confirmedEntries) {
    for (const value of values) {
      const status = (value.finalReviewStatus ?? '').trim().toUpperCase();
      if (['REJECTED', 'FAIL', 'NG'].includes(status)) {
        rejectedPoints.add(`${entryIndex}:${value.templateItemId}`);
      }
    }
  }
  for (const { entryIndex, values } of inspectorEntries) {
    for (const value of values) {
      if (
        value.inspectorJudgementResult === 'FAIL' ||
        (value.inspectorValue != null &&
          !isValueWithinTolerance(value.templateItem, value.inspectorValue))
      ) {
        rejectedPoints.add(`${entryIndex}:${value.templateItemId}`);
      }
    }
  }
  return rejectedPoints.size;
}
