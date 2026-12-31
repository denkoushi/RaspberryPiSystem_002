import type { AlternateCheckChange, AlternateMove, AlternateRows } from '../planning-board-alternate-rows.js';
import type {
  GrindingPlanningBoardProcess,
  GrindingPlanningBoardScheduleSource,
  GrindingPlanningBoardCategory,
  GrindingPlanningBoardDueScope,
  GrindingPlanningBoardSpecialDueKind,
  GrindingPlanningBoardItem,
  GrindingPlanningBoardLaneRevisions,
  GrindingPlanningBoardTestBar,
  GrindingPlanningBoardResourceDailyHours,
  GrindingPlanningBoardFirstProcessState,
  SessakuPieceQuantityWarning,
  GrindingPlanningBoardRequiredMinutesSource,
  ProductionScheduleSameModelResourceGroup,
  GrindingPlanningBoardResourceMinutesResponse,
  GrindingPlanningBoardResourcePartMinutesSnapshot,
  GrindingPlanningBoardResourcePartOpMinutes,
} from './production-schedule-grinding-planning-board.js';

export type PlanningPairMembership = { partCode: string; pairId: string | null; partner: string | null };
export type PlanningPairRecord = { id: string; firstPartCode: string; firstPartName: string; secondPartCode: string; secondPartName: string };
export type PlanningPairWrite = { expectedMemberships?: PlanningPairMembership[] };
export interface GrindingPlanningBoardDueScopeResponse {
  success: true;
  sourceGenerationToken: string;
  scopeRevision: string;
  items: (GrindingPlanningBoardItem & { overrideVersion: number; previousItemRevision: string; previousOverrideVersion: number })[];
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  previousLaneRevisions?: GrindingPlanningBoardLaneRevisions;
}
export interface GrindingPlanningBoardDueScopeRequest {
  laneCategory?: GrindingPlanningBoardCategory;
  sourceGenerationToken: string;
  scopeRevision: string;
  scope: GrindingPlanningBoardDueScope;
  dueDate: string;
  dueSource?: 'excel' | 'scaw';
}

export type GrindingPlanningBoardDueRequest =
  | { kind: 'date'; date: string }
  | { kind: 'offsetDays'; days: number }
  | { kind: 'restore' };
export interface GrindingPlanningBoardItemReference {
  itemId: string;
  itemRevision: string;
  overrideVersion?: number;
}
export interface GrindingPlanningBoardTestBarPartCandidatesResponse {
  parts: Array<{ partName: string; machineStock: boolean }>;
  recent: string[];
}
export interface GrindingPlanningBoardTestBarCreateRequest {
  partName?: string | null;
  sourceRevision: string;
  laneCategory?: GrindingPlanningBoardCategory;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  dueSource?: 'excel' | 'scaw';
  resourceCd: string;
  minutes: number;
  afterItem?: GrindingPlanningBoardItemReference;
}
/** テスト加工の時間(分)の範囲と刻み。画面と API で共通に使う。 */
export const TEST_BAR_MINUTES = { min: 5, max: 1440, step: 5 } as const;
export function isValidTestBarMinutes(minutes: unknown): minutes is number {
  return Number.isInteger(minutes) && (minutes as number) >= TEST_BAR_MINUTES.min && (minutes as number) <= TEST_BAR_MINUTES.max;
}
export function stepTestBarMinutes(minutes: number, delta: number): number {
  return Math.max(TEST_BAR_MINUTES.min, Math.min(TEST_BAR_MINUTES.max, minutes + delta));
}
export type GrindingPlanningBoardTestBarAction = 'delete' | 'restore' | 'complete' | 'incomplete' | 'minutes' | 'rename' | 'mount' | 'unmount';

export function isValidTestBarPartName(value: string, allowEmpty = false): boolean {
  const length = [...value.trim()].length;
  return length <= 200 && (allowEmpty || length > 0);
}

export interface GrindingPlanningBoardTestBarMutationRequest {
  partName?: string;
  mountedPalletNo?: number | null;
  restoreAfterItemId?: string | null;
  /** PUT /minutes のときだけ必須。他の動作では送らない。 */
  minutes?: number;
  dueSource?: 'excel' | 'scaw';
  sourceRevision: string;
  laneCategory?: GrindingPlanningBoardCategory;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  expectedVersion: number;
}
export interface GrindingPlanningBoardTestBarMutationResponse {
  sourceRevision: string;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  testBar: GrindingPlanningBoardTestBar;
  testBars: GrindingPlanningBoardTestBar[];
  items: GrindingPlanningBoardItem[];
  nextTestBarSequence: number;
}

export interface GrindingPlanningBoardPlacementsRequest {
  dueSource?: 'excel' | 'scaw';
  laneCategory?: GrindingPlanningBoardCategory;
  restore?: true;
  placements: {
    resourceCd: string;
    after: string | null;
    before: string | null;
    items: (GrindingPlanningBoardItemReference & {
      orderPinned?: boolean;
      expectedMountedResourceCd: string | null;
      restoreRank?: number | null;
    })[];
  }[];
}

export type PlanningBoardRestorePosition = { before: string | null; after: string | null; sequence: number };

export interface GrindingPlanningBoardOverridesResponse {
  previousItemRevisions?: Record<string, string>;
  restorePositions?: Record<string, PlanningBoardRestorePosition>;
  previousLaneRevisions?: GrindingPlanningBoardLaneRevisions;
  sourceRevision: string;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  testBars?: GrindingPlanningBoardTestBar[];
  items: GrindingPlanningBoardItem[];
}

export interface GrindingPlanningBoardMountTimingRequest {
  itemId: string;
  sourceRowId?: string;
  expectedCountingStartedAt: string;
  countingStartedAt: string;
}

export interface GrindingPlanningBoardMountTimingResponse {
  countingStartedAt: string;
}

export interface GrindingPlanningBoardOverrideItemRequest {
  mountedResourceCd?: string | null;
  mountedPalletNo?: number | null;
  /** The mount this screen showed when it decided; a different current mount rejects the write as stale. Omitted by older screens. */
  expectedMountedResourceCd?: string | null;
  itemId: string;
  itemRevision: string;
  overrideVersion?: number;
  resourceCd?: string | null;
  due?: GrindingPlanningBoardDueRequest;
  entered?: boolean;
  restorePosition?: PlanningBoardRestorePosition;
  alternateRank?: number | null;
  specialDue?: GrindingPlanningBoardSpecialDueKind | null;
}

export interface GrindingPlanningBoardOverridesRequest {
  /** Asks for restore anchors. A filtered source means its visible slots are reordered next, so only hidden bars anchor. */
  reorderSource?: GrindingPlanningBoardScheduleSource;
  entryOrder?: true;
  movedIds?: string[];
  dueSource?: 'excel' | 'scaw';
  sourceRevision: string;
  laneCategory?: GrindingPlanningBoardCategory;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  items: GrindingPlanningBoardOverrideItemRequest[];
}

export interface GrindingPlanningBoardPinsRequest {
  dueSource?: 'excel' | 'scaw';
  sourceRevision: string;
  items: { itemId: string; itemRevision: string; overrideVersion?: number }[];
  pinned: boolean;
}

export interface GrindingPlanningBoardRankRequest {
  dueSource?: 'excel' | 'scaw';
  sourceRevision: string;
  laneCategory?: GrindingPlanningBoardCategory;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  itemId: string;
  itemRevision: string;
  overrideVersion?: number;
  alternateRank: number | null;
}

export interface GrindingPlanningBoardRankResponse {
  sourceRevision: string;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  itemId: string;
  itemRevision: string;
  overrideVersion: number;
  alternateRank: number | null;
  /** Later bars of the same piece, whose revisions the save also changed. */
  laterItems?: GrindingPlanningBoardItem[];
}

export type GrindingPlanningBoardResourceOrderPlacement = 'before' | 'after';

export interface GrindingPlanningBoardResourceOrderRequest {
  dueSource?: 'excel' | 'scaw';
  scheduleSource?: GrindingPlanningBoardScheduleSource;
  sourceRevision: string;
  laneCategory?: GrindingPlanningBoardCategory;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  itemId: string;
  itemRevision: string;
  overrideVersion?: number;
  targetItemId: string;
  targetItemRevision: string;
  targetOverrideVersion?: number;
  placement: GrindingPlanningBoardResourceOrderPlacement;
}

export interface GrindingPlanningBoardResourceOrderBulkRequest {
  arrivedIds?: string[];
  movedIds?: string[];
  dueSource?: 'excel' | 'scaw';
  scheduleSource?: GrindingPlanningBoardScheduleSource;
  sourceRevision: string;
  laneCategory?: GrindingPlanningBoardCategory;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  resourceCd: string;
  items: { itemId: string; itemRevision: string; overrideVersion?: number; orderPinned?: boolean }[];
}

export interface GrindingPlanningBoardResourceMoveRequest {
  dueSource?: 'excel' | 'scaw';
  scheduleSource?: GrindingPlanningBoardScheduleSource;
  sourceRevision: string;
  laneCategory?: GrindingPlanningBoardCategory;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  move: { itemId: string; itemRevision: string; overrideVersion?: number; resourceCd: string; expectedMountedResourceCd?: string | null };
  items: { itemId: string; itemRevision: string; overrideVersion?: number; orderPinned?: boolean }[];
}

// Wire format only. Local operations always keep the full item references.
export const GRINDING_PLANNING_BOARD_ITEM_REVISION_TAG_LENGTH = 12;
/** The end of an item revision, enough to notice a change after display. Test bar revisions end with their version. */
export const grindingPlanningBoardItemRevisionTag = (itemRevision: string) => itemRevision.slice(-GRINDING_PLANNING_BOARD_ITEM_REVISION_TAG_LENGTH);

export type GrindingPlanningBoardCompactOrder = {
  itemIds: string[];
  /** One tag per item in `itemIds`, in the same order. */
  itemRevisionTags: string[];
  itemChecks: GrindingPlanningBoardResourceOrderBulkRequest['items'];
  laneCategory: GrindingPlanningBoardCategory;
  laneRevisions: GrindingPlanningBoardLaneRevisions;
};

export type GrindingPlanningBoardResourceOrderBulkBody = GrindingPlanningBoardResourceOrderBulkRequest |
  (Omit<GrindingPlanningBoardResourceOrderBulkRequest, 'items' | 'movedIds'> & GrindingPlanningBoardCompactOrder & {
    movedIds?: string[] | 'all';
  });
export type GrindingPlanningBoardResourceMoveBody = GrindingPlanningBoardResourceMoveRequest |
  (Omit<GrindingPlanningBoardResourceMoveRequest, 'items'> & GrindingPlanningBoardCompactOrder);

export interface GrindingPlanningBoardResourceMoveResponse {
  restorePositions?: GrindingPlanningBoardOverridesResponse['restorePositions'];
  /** Both guarded lanes were projected with the same display fields as the board read. */
  completeLaneItems?: true;
  sourceRevision: string;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  items: GrindingPlanningBoardItem[];
}

export interface GrindingPlanningBoardResourceOrderResponse {
  testBars?: GrindingPlanningBoardTestBar[];
  sourceRevision: string;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  items: GrindingPlanningBoardItem[];
}

export interface GrindingPlanningBoardSeibanOrderRequest {
  movedIds?: string[];
  process: GrindingPlanningBoardProcess;
  expectedSeibanOrder?: string[];
  expectedUncheckedFseibans?: string[];
  sourceRevision: string;
  fseibans: string[];
}

export interface GrindingPlanningBoardSeibanChecksRequest {
  process: GrindingPlanningBoardProcess;
  expectedAlternatePartKeys?: string[];
  expectedSeibanOrder?: string[];
  expectedUncheckedFseibans?: string[];
  sourceRevision: string;
  uncheckedFseibans: string[];
  /** When present only these parts change. Board visibility is preserved. */
  alternateChange?: AlternateCheckChange;
  /** expectedKeys: the same parts' order the terminal saw, so a newer order from another terminal is not overwritten. */
  alternateOrder?: { movedIds?: string[]; keys: string[]; expectedKeys?: string[] };
  alternateMove?: AlternateMove;
}

/** Whether the saved relative order of the viewed parts is still what the terminal saw. */
export function alternateOrderUnchanged(current: readonly string[], expected: readonly string[]) {
  const saved = new Set(current);
  const viewed = expected.filter(key => saved.has(key));
  const wanted = new Set(viewed);
  const actual = current.filter(key => wanted.has(key));
  return actual.length === viewed.length && actual.every((key, index) => key === viewed[index]);
}

/** Replace only the slots of registered, still-checked parts in the submitted order. */
export function reorderAlternatePartKeys(current: readonly string[], requested: readonly string[], registered: readonly string[]) {
  const seibans = new Set(registered);
  const positions = new Map(current.map((key, index) => [key, index]));
  const keys = [...new Set(requested)].filter(key => positions.has(key) && seibans.has((JSON.parse(key) as unknown[])[0] as string));
  const slots = keys.map(key => positions.get(key)!).sort((a, b) => a - b);
  const next = [...current];
  slots.forEach((slot, index) => { next[slot] = keys[index]!; });
  return next;
}

export interface GrindingPlanningBoardSeibanChecksResponse {
  seibanOrder?: string[];
  sourceRevision: string;
  uncheckedFseibans: string[];
  alternatePartKeys?: string[];
  alternateRows?: AlternateRows;
}

export interface GrindingPlanningBoardResourceCapacityRequest {
  expectedSettingsVersion?: number;
  resourceCd: string;
  dailyHours?: GrindingPlanningBoardResourceDailyHours;
  runsThroughBreaks?: boolean;
  unitSplitEnabled?: boolean | null;
}

export interface GrindingPlanningBoardArrivalRequest {
  expectedManualArrivalDate?: string | null;
  dueSource?: 'excel' | 'scaw';
  itemId: string;
  itemRevision: string;
  overrideVersion?: number;
}

export interface GrindingPlanningBoardFirstProcessArrivalRequest extends GrindingPlanningBoardArrivalRequest {
  expectedFirstProcessState?: GrindingPlanningBoardFirstProcessState;
  state: GrindingPlanningBoardFirstProcessState;
}

export interface GrindingPlanningBoardFirstProcessArrivalResponse {
  itemId: string;
  firstProcessState: GrindingPlanningBoardFirstProcessState;
}

export interface GrindingPlanningBoardArrivalResponse {
  itemId: string;
  manualArrivalDate: string | null;
}
/** 1つの指示を分けられる片の数の上限。 */
export const SESSAKU_PIECE_LIMIT = 50;
export const sessakuPieceLimitMessage = `片は${SESSAKU_PIECE_LIMIT}までです`;

export interface SessakuPiecesSplitRequest {
  laneCategory?: GrindingPlanningBoardCategory;
  /** Skips reading the lanes; the reply then has no lane revisions. */
  omitLaneRevisions?: boolean;
  dueSource?: 'excel' | 'scaw';
  parentItemId: string;
  targetPieceId?: string;
  quantities: number[];
  expectedPieceSetVersion: number;
  itemRevision: string;
}
export interface SessakuPiecesMergeRequest {
  laneCategory?: GrindingPlanningBoardCategory;
  omitLaneRevisions?: boolean;
  dueSource?: 'excel' | 'scaw';
  parentItemId: string;
  pieceIds: string[];
  expectedPieceSetVersion: number;
  itemRevisions: Record<string, string>;
}
export interface SessakuPieceOpSplitRequest {
  laneCategory?: GrindingPlanningBoardCategory;
  omitLaneRevisions?: boolean;
  dueSource?: 'excel' | 'scaw';
  itemId: string;
  fromOpNo: number;
  expectedPieceSetVersion: number;
  itemRevision: string;
}
export type SessakuPieceOpMergeRequest = Omit<SessakuPieceOpSplitRequest, 'fromOpNo'>;
export interface SessakuPieceOpsConfigureRequest extends SessakuPieceOpMergeRequest {
  resourceCd: string;
  minutes: number[];
  expectedOpIds: string[];
  expectedSettingsVersion?: number;
  expectedMinutes: Exclude<GrindingPlanningBoardResourcePartMinutesRequest['expectedMinutes'], undefined>;
}
export interface SessakuPieceOpsClearRequest extends SessakuPieceOpMergeRequest {
  scope: 'piece' | 'set';
}
export type SessakuPieceOpsConfigureResponse = SessakuPiecesMutationResponse;
export type SessakuPieceOpsClearResponse = SessakuPiecesMutationResponse;
export type SessakuPieceOpSplitResponse = SessakuPiecesMutationResponse;
export type SessakuPieceOpMergeResponse = SessakuPiecesMutationResponse;

export interface SessakuPieceCompletionRequest {
  laneCategory?: GrindingPlanningBoardCategory;
  omitLaneRevisions?: boolean;
  itemId?: string;
  dueSource?: 'excel' | 'scaw';
  intent: 'complete' | 'incomplete';
  expectedPieceSetVersion: number;
  itemRevision: string;
}
export interface SessakuPiecesMutationResponse {
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  previousLaneRevisions?: GrindingPlanningBoardLaneRevisions;
  resourceMinutes?: GrindingPlanningBoardResourceMinutesResponse;
  previousItemRevisions?: Record<string, string>;
  parentItem?: GrindingPlanningBoardItem;
  /** 変更前の ID（選択を外すためのもの） */
  affectedItemIds?: string[];
  parentItemId: string;
  pieceSetVersion: number;
  quantityWarning: SessakuPieceQuantityWarning | null;
  pieces: GrindingPlanningBoardItem[];
  parentIsCompleted: boolean;
  sourceRowId: string;
  /** 保存の直前と直後の盤面の版(GET の sourceRevision と同じ形) */
  previousSourceRevision?: string;
  sourceRevision?: string;
}
export interface KioskSameModelResourceGroupsRequest {
  expectedSettingsVersion?: number;
  groups: ProductionScheduleSameModelResourceGroup[];
  resolutions?: Record<string, string>;
}
export interface ProductionScheduleSameModelMinutesConflictDetails {
  fhincds: string[];
  values: Record<string, Record<string, {
    perUnitMinutes: number;
    setupMinutes: number;
    ops: Array<{ opNo: number; setupMinutes: number | null; minutes: number }>;
  }>>;
}
export interface GrindingPlanningBoardResourceMinutesSourceRequest {
  expectedSettingsVersion?: number;
  resourceCd: string;
  source: GrindingPlanningBoardRequiredMinutesSource;
}
export interface GrindingPlanningBoardResourcePartMinutesRequest {
  resourceCd: string;
  fhincd: string;
  perUnitMinutes: number | null;
  setupMinutes: number;
  ops?: GrindingPlanningBoardResourcePartOpMinutes[];
  expectedOpIds?: string[];
  /** Saved values when editing began; null means unregistered, omission keeps legacy behavior. */
  expectedSettingsVersion?: number;
  expectedMinutes?: GrindingPlanningBoardResourcePartMinutesSnapshot | null;
}
export interface SessakuPiecesAutoUnitSplitResponse {
  splitCount: number;
  skippedCount: number;
  hasMore: boolean;
}
export type SessakuPieceOpCompletionRequest = SessakuPieceCompletionRequest;

/** The alternate rank saved with an override: an explicit rank wins. A resource change clears it. */
export function savedPlanningBoardAlternateRank(params: {
  requested: number | null | undefined; resourceChanged: boolean; dueChanged: boolean; entered: boolean | undefined; current: number | null;
}): number | null {
  if (params.requested !== undefined) return params.requested;
  if (params.resourceChanged) return null;
  return params.dueChanged && !params.entered ? null : params.current;
}
