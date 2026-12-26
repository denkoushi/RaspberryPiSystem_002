import { ApiError } from '../../../lib/errors.js';
import { grindingPlanningBoardDueSourceSchema, planningBoardPlantSchema } from '../../../services/production-schedule/grinding-planning-board/shared.js';
import { z } from 'zod';
import { MAX_ALTERNATE_RANK, GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE, GRINDING_PLANNING_BOARD_ITEM_REVISION_TAG_LENGTH as tagLength, GRINDING_PLANNING_BOARD_OVERRIDE_ITEM_LIMIT as overrideLimit, GRINDING_PLANNING_BOARD_PROCESSES, GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ID_LIMIT as idLimit, GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT as itemLimit, GRINDING_PLANNING_BOARD_SCHEDULE_SOURCES, uniqueNonEmpty } from '@raspi-system/shared-types';
import type { GrindingPlanningBoardProcessChipsRequest } from '@raspi-system/shared-types';
import { grindingPlanningBoardCategorySchema } from './shared.js';
import { offsetDateTimeSchema } from '../../../lib/offset-datetime-schema.js';

export const scheduleSourceSchema = z.enum(GRINDING_PLANNING_BOARD_SCHEDULE_SOURCES).default('both');
export const pairPartNameSchema = z.string().refine((name) => Boolean(name.trim()) && !name.includes('\u0000') && [...name].length <= 200);
export const pairPartCodeSchema = pairPartNameSchema.transform((code) => code.trim());

export const querySchema = z.object({
  plant: planningBoardPlantSchema.optional(),
  scheduleSource: scheduleSourceSchema,
  dueSource: grindingPlanningBoardDueSourceSchema,
  view: z.enum(['seiban', 'resource']).default('seiban'),
  category: grindingPlanningBoardCategorySchema,
  includePieces: z.enum(['true', 'false']).optional().transform((value) => value === 'true'),
  includeMountedSeibans: z.enum(['true', 'false']).optional().transform((value) => value === 'true'),
  includeLoad: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
  fseibans: z.string().max(4000).optional(),
  cursor: z.coerce.number().int().min(0).optional(),
  snapshotId: z.string().min(1).max(200).optional(),
  pageSize: z.coerce.number().int().min(1).max(GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE).optional(),
  completionFilter: z.enum(['all', 'complete', 'incomplete']).default('all'),
  boardFields: z.enum(['first']).optional()
}).superRefine((value, context) => {
  if (value.snapshotId && value.cursor == null) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['cursor'], message: 'snapshotId 指定時は cursor が必要です' });
  }
  if (value.cursor != null && value.cursor > 0 && !value.snapshotId) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['snapshotId'], message: '続きの cursor には snapshotId が必要です' });
  }
});

export const sourceRevisionSchema = z.string().min(1).max(256);
const laneCategorySchema = z.enum(['grinding', 'cutting', 'all']).optional();
export const expectedUncheckedFseibans = z.array(z.string().trim().min(1).max(100)).optional();
const laneRevisionsSchema = z.record(z.string().min(1).max(20), z.string().regex(/^[0-9a-f]{64}$/)).optional();
/** Every lane-checked save accepts both, so a new save type cannot drop one. */
export const laneGuardShape = { laneCategory: laneCategorySchema, laneRevisions: laneRevisionsSchema };
const mountTimeSchema = offsetDateTimeSchema;
export const palletNoSchema = z.number().int().min(1).max(99);
export const testBarIdSchema = z.string().uuid();
export const mountTimingBodySchema = z.object({
  itemId: z.string().min(1).max(1000),
  sourceRowId: z.string().min(1).max(1000).optional(),
  expectedCountingStartedAt: mountTimeSchema,
  countingStartedAt: mountTimeSchema
}).refine(({ itemId, sourceRowId }) => itemId.startsWith('test:')
  ? sourceRowId === undefined && testBarIdSchema.safeParse(itemId.slice('test:'.length)).success
  : sourceRowId !== undefined, { path: ['itemId'] });

export const processChipsBodySchema: z.ZodType<GrindingPlanningBoardProcessChipsRequest> = z.object({
  parts: z.array(z.object({
    fseiban: z.string().trim().min(1).max(100),
    productNo: z.string().trim().max(100),
    fhincd: z.string().trim().min(1).max(100)
  })).max(1000),
  version: z.string().max(64).optional()
});

const dueSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('date'), date: z.string() }),
  z.object({ kind: z.literal('offsetDays'), days: z.number().int() }),
  z.object({ kind: z.literal('restore') })
]);

const specialDueSchema = z.enum(['today', 'overnight']);

const orderId = z.string().min(1).max(2_000);
export const overridesBodySchema = z.object({
  reorderSource: scheduleSourceSchema.removeDefault().optional(),
  movedIds: z.array(z.string().min(1).max(2_000)).max(overrideLimit).optional(),
  entryOrder: z.literal(true).optional(),
  dueSource: grindingPlanningBoardDueSourceSchema,
  sourceRevision: sourceRevisionSchema,
  ...laneGuardShape,
  items: z.array(z.object({
    itemId: z.string().min(1).max(2_000),
    itemRevision: z.string().min(1).max(200),
    overrideVersion: z.number().int().min(0).optional(),
    resourceCd: z.string().max(20).nullable().optional(),
    mountedResourceCd: z.string().trim().min(1).max(20).nullable().optional(),
    mountedPalletNo: palletNoSchema.nullable().optional(),
    expectedMountedResourceCd: z.string().trim().min(1).max(20).nullable().optional(),
    due: dueSchema.optional(),
    specialDue: specialDueSchema.nullable().optional(),
    entered: z.boolean().optional(),
    restorePosition: z.object({ before: orderId.nullable(), after: orderId.nullable(),
      sequence: z.number().int().nonnegative() }).optional(),
    alternateRank: z.number().int().min(1).max(MAX_ALTERNATE_RANK).nullable().optional()
  })).min(1).max(overrideLimit)
});

export const arrivalBodySchema = z.object({
  dueSource: grindingPlanningBoardDueSourceSchema,
  itemId: z.string().min(1).max(1000),
  itemRevision: z.string().min(1).max(200),
  overrideVersion: z.number().int().min(0).optional()
});

export const pinsBodySchema = z.object({
  dueSource: grindingPlanningBoardDueSourceSchema,
  sourceRevision: sourceRevisionSchema,
  items: z.array(z.object({
    itemId: z.string().min(1).max(2_000),
    itemRevision: z.string().min(1).max(200),
    overrideVersion: z.number().int().min(0).optional()
  })).min(1).max(2_000),
  pinned: z.boolean()
});

export const rankBodySchema = z.object({
  dueSource: grindingPlanningBoardDueSourceSchema,
  sourceRevision: sourceRevisionSchema,
  ...laneGuardShape,
  itemId: z.string().min(1).max(2_000),
  itemRevision: z.string().min(1).max(200),
  overrideVersion: z.number().int().min(0).optional(),
  alternateRank: z.number().int().min(1).max(MAX_ALTERNATE_RANK).nullable()
});

export const resourceOrderBodySchema = z.object({
  dueSource: grindingPlanningBoardDueSourceSchema,
  scheduleSource: scheduleSourceSchema,
  sourceRevision: sourceRevisionSchema,
  ...laneGuardShape,
  itemId: z.string().min(1).max(2_000),
  itemRevision: z.string().min(1).max(200),
  overrideVersion: z.number().int().min(0).optional(),
  targetItemId: z.string().min(1).max(2_000),
  targetItemRevision: z.string().min(1).max(200),
  targetOverrideVersion: z.number().int().min(0).optional(),
  placement: z.enum(['before', 'after'])
});

const rankedItem = z.object({
  itemId: orderId,
  itemRevision: z.string().min(1).max(200),
  overrideVersion: z.number().int().min(0).optional(),
  orderPinned: z.boolean().optional()
});
const orderBase = {
  dueSource: grindingPlanningBoardDueSourceSchema,
  scheduleSource: scheduleSourceSchema,
  sourceRevision: sourceRevisionSchema
};
const originalOrder = {
  ...orderBase, ...laneGuardShape,
  items: z.array(rankedItem).min(1).max(itemLimit).refine(items => new Set(items.map(i => i.itemId)).size === items.length),
  itemIds: z.never().optional(), itemChecks: z.never().optional(), itemRevisionTags: z.never().optional()
};
const compactOrder = {
  ...orderBase, items: z.never().optional(),
  laneCategory: laneCategorySchema.unwrap(),
  laneRevisions: laneRevisionsSchema.unwrap().refine(revisions => Object.keys(revisions).length > 0),
  itemIds: z.array(orderId).min(1).max(idLimit),
  itemRevisionTags: z.array(z.string().min(1).max(tagLength)).min(1).max(idLimit),
  itemChecks: z.array(rankedItem).max(idLimit)
};
function validChecks(value: { itemIds: string[]; itemRevisionTags: string[]; itemChecks: { itemId: string }[] }, moved: string[] = []) {
  const ids = new Set(value.itemIds);
  const checks = new Set(value.itemChecks.map(i => i.itemId));
  return ids.size === value.itemIds.length && value.itemRevisionTags.length === value.itemIds.length && checks.size === value.itemChecks.length &&
    value.itemChecks.every(i => ids.has(i.itemId)) && moved.every(id => checks.has(id));
}

const resourceCd = z.string().trim().min(1).max(20);
export const placementsBodySchema = z.object({
  dueSource: grindingPlanningBoardDueSourceSchema,
  scheduleSource: scheduleSourceSchema.removeDefault().optional(),
  laneCategory: laneCategorySchema,
  restore: z.literal(true).optional(),
  placements: z.array(z.object({
    resourceCd, after: orderId.nullable(), before: orderId.nullable(),
    items: z.array(rankedItem.extend({
      expectedMountedResourceCd: resourceCd.nullable().optional(),
      restoreRank: z.number().int().min(1).max(MAX_ALTERNATE_RANK).nullable().optional()
    }).strict()).min(1).max(itemLimit)
  }).strict()).min(1).max(itemLimit)
}).strict().refine(({ placements, restore }) => {
  const moved = new Set<string>();
  for (const { items } of placements) for (const item of items) {
    if (moved.has(item.itemId) || item.itemId.startsWith('test:') || (!restore && item.restoreRank !== undefined)) return false;
    moved.add(item.itemId);
  }
  return moved.size <= itemLimit && placements.every(({ after, before }) =>
    !(after && moved.has(after)) && !(before && moved.has(before)) && !(after && after === before));
});

export const resourceOrderBulkBodySchema = z.union([
  z.object({ ...originalOrder, resourceCd, arrivedIds: z.array(orderId).max(itemLimit).optional(), movedIds: z.array(orderId).max(itemLimit).optional() }),
  z.object({ ...compactOrder, resourceCd, arrivedIds: z.array(orderId).max(idLimit).optional(), movedIds: z.union([z.array(orderId).max(idLimit), z.literal('all')]).optional() })
    .refine(value => validChecks(value, value.movedIds === 'all' ? [] : value.movedIds))
]);

const move = rankedItem.omit({ orderPinned: true }).extend({
  resourceCd, expectedMountedResourceCd: resourceCd.nullable().optional()
});
export const resourceMoveBodySchema = z.union([
  z.object({ ...originalOrder, move }),
  z.object({ ...compactOrder, move }).refine(value => validChecks(value, [value.move.itemId]))
]).refine(value => (value.items ?? value.itemChecks).some(item => item.itemId === value.move.itemId &&
  item.itemRevision === value.move.itemRevision && item.overrideVersion === value.move.overrideVersion),
{ message: '移動するアイテムを含む重複しない並び順を指定してください' });

export const processSchema = z.preprocess(value => {
  if (value === undefined) {
    throw new ApiError(409, '工程を選択するため再読み込みしてください', undefined, 'STALE_PLANNING_BOARD');
  }
  return value;
}, z.enum(GRINDING_PLANNING_BOARD_PROCESSES));
export const orderBodySchema = z.object({
  movedIds: expectedUncheckedFseibans,
  process: processSchema,
  sourceRevision: sourceRevisionSchema, expectedSeibanOrder: expectedUncheckedFseibans, expectedUncheckedFseibans,
  fseibans: z.array(z.string().min(1).max(100))
});

const dueScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('seiban') }),
  z.object({ kind: z.literal('processing'), processingType: z.string().min(1).max(20) })
]);

export const dueScopeRequestSchema = z.object({
  laneCategory: laneCategorySchema,
  // The shell generation token contains the serialized read context and can
  // exceed the short sourceRevision limit used by the rank endpoints.
  sourceGenerationToken: z.string().min(1).max(16_384),
  scopeRevision: z.string().regex(/^[0-9a-f]{64}$/),
  scope: dueScopeSchema,
  dueDate: z.string().max(20),
  dueSource: grindingPlanningBoardDueSourceSchema
});

export const seibanParamSchema = z.object({
  fseiban: z.string().transform((value) => value.trim()).pipe(z.string().min(1).max(20))
});

export function parseFseibans(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  return uniqueNonEmpty(value.split(','));
}
