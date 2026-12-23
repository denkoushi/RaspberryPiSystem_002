import { z } from 'zod';

import { apiProcessGroupSchema } from '../../services/part-measurement/part-measurement-process-group.adapter.js';

export const placementFeedbackSchema = z.object({
  runId: z.string().guid(),
  processGroup: apiProcessGroupSchema,
  saveId: z.string().guid()
});

export const placementOriginSchema = z.object({
  pointKey: z.string().guid(),
  proposalId: z.string().guid().optional()
});

export type PlacementFeedbackSource = {
  placementFeedback?: Array<{
    action: string;
    runId: string;
    processGroup: string;
    itemId: string | null;
    pointKey: string | null;
    proposalId: string | null;
  }>;
};

/** Adds the placement run and each point's origin so the editor can keep tracking them. */
export function serializePlacementItems<T extends { id: string }>(
  template: PlacementFeedbackSource & { processGroup: string },
  items: T[]
) {
  const feedback = template.placementFeedback?.filter((row) => row.processGroup === template.processGroup);
  const runId = feedback?.find((row) => row.action === 'VERSION_SAVED')?.runId;
  if (!runId) return { items };
  const origins = new Map(feedback?.filter((row) => row.action === 'SAVED').map((row) => [row.itemId, row]));
  return {
    runId,
    items: items.map((item) => {
      const origin = origins.get(item.id);
      if (!origin?.pointKey) return item;
      const { pointKey, proposalId } = origin;
      return { ...item, placementOrigin: { pointKey, ...(proposalId && { proposalId }) } };
    })
  };
}
