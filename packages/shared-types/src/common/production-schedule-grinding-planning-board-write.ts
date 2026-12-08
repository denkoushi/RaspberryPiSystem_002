import type {
  GrindingPlanningBoardScheduleSource,
  GrindingPlanningBoardCategory,
  GrindingPlanningBoardDueScope,
  GrindingPlanningBoardSpecialDueKind,
  GrindingPlanningBoardItem,
  GrindingPlanningBoardLaneRevisions,
  GrindingPlanningBoardLaneVersions,
  GrindingPlanningBoardLaneWriteResult,
  GrindingPlanningBoardTestBar,
  GrindingPlanningBoardResourceDailyHours,
  GrindingPlanningBoardFirstProcessState,
  SessakuPieceQuantityWarning,
  GrindingPlanningBoardRequiredMinutesSource,
  ProductionScheduleSameModelResourceGroup,
  GrindingPlanningBoardResourcePartMinutesSnapshot,
  GrindingPlanningBoardResourcePartOpMinutes,
} from './production-schedule-grinding-planning-board.js';

export interface GrindingPlanningBoardDueScopeRequest {
  sourceGenerationToken: string;
  scopeRevision: string;
  scope: GrindingPlanningBoardDueScope;
  dueDate: string;
}

export type GrindingPlanningBoardDueRequest =
  | { kind: 'date'; date: string }
  | { kind: 'offsetDays'; days: number }
  | { kind: 'restore' };
/** The visible neighbours of the edited bar before the edit. Null marks a lane boundary. */
export interface GrindingPlanningBoardOrigin {
  previousItemId: string | null;
  nextItemId: string | null;
}

export interface GrindingPlanningBoardItemReference {
  itemId: string;
  itemRevision: string;
  overrideVersion?: number;
  placementRevision?: string;
  origin?: GrindingPlanningBoardOrigin;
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
  expectedLaneVersions?: GrindingPlanningBoardLaneVersions;
  dueSource?: 'excel' | 'scaw';
  resourceCd: string;
  minutes: number;
  scheduleSource?: GrindingPlanningBoardScheduleSource;
  afterItem?: GrindingPlanningBoardItemReference;
  beforeItemId?: string | null;
  beforePlacementRevision?: string;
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
  expectedLaneVersions?: GrindingPlanningBoardLaneVersions;
  expectedVersion: number;
  placementRevision?: string;
  origin?: GrindingPlanningBoardOrigin;
}
export interface GrindingPlanningBoardTestBarMutationResponse extends GrindingPlanningBoardLaneWriteResult {
  sourceRevision: string;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  testBar: GrindingPlanningBoardTestBar;
  testBars: GrindingPlanningBoardTestBar[];
  items: GrindingPlanningBoardItem[];
  nextTestBarSequence: number;
}

export interface GrindingPlanningBoardOverridesResponse extends GrindingPlanningBoardLaneWriteResult {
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

export interface GrindingPlanningBoardOverrideItemRequest extends GrindingPlanningBoardItemReference {
  mountedResourceCd?: string | null;
  mountedPalletNo?: number | null;
  resourceCd?: string | null;
  due?: GrindingPlanningBoardDueRequest;
  entered?: boolean;
  orderPinned?: boolean;
  alternateRank?: number | null;
  specialDue?: GrindingPlanningBoardSpecialDueKind | null;
}

export interface GrindingPlanningBoardOverridesRequest {
  scheduleSource?: GrindingPlanningBoardScheduleSource;
  entryOrder?: true;
  dueSource?: 'excel' | 'scaw';
  sourceRevision: string;
  laneCategory?: GrindingPlanningBoardCategory;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  expectedLaneVersions?: GrindingPlanningBoardLaneVersions;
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
  expectedLaneVersions?: GrindingPlanningBoardLaneVersions;
  itemId: string;
  itemRevision: string;
  overrideVersion?: number;
  alternateRank: number | null;
}

export interface GrindingPlanningBoardRankResponse extends GrindingPlanningBoardLaneWriteResult {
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

export interface GrindingPlanningBoardResourceOrderRequest extends GrindingPlanningBoardItemReference {
  dueSource?: 'excel' | 'scaw';
  scheduleSource?: GrindingPlanningBoardScheduleSource;
  sourceRevision: string;
  laneCategory?: GrindingPlanningBoardCategory;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  expectedLaneVersions?: GrindingPlanningBoardLaneVersions;
  targetItemId: string;
  targetItemRevision: string;
  targetPlacementRevision?: string;
  oppositeItemId?: string | null;
  oppositePlacementRevision?: string;
  targetOverrideVersion?: number;
  placement: GrindingPlanningBoardResourceOrderPlacement;
}

export interface GrindingPlanningBoardResourceOrderBulkRequest {
  dueSource?: 'excel' | 'scaw';
  scheduleSource?: GrindingPlanningBoardScheduleSource;
  sourceRevision: string;
  laneCategory?: GrindingPlanningBoardCategory;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  expectedLaneVersions?: GrindingPlanningBoardLaneVersions;
  resourceCd: string;
  items: GrindingPlanningBoardItemReference[];
}

export interface GrindingPlanningBoardResourceMoveRequest {
  dueSource?: 'excel' | 'scaw';
  scheduleSource?: GrindingPlanningBoardScheduleSource;
  sourceRevision: string;
  laneCategory?: GrindingPlanningBoardCategory;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  expectedLaneVersions?: GrindingPlanningBoardLaneVersions;
  move: GrindingPlanningBoardItemReference & { resourceCd: string };
  items: GrindingPlanningBoardItemReference[];
}

export interface GrindingPlanningBoardResourceMoveResponse extends GrindingPlanningBoardLaneWriteResult {
  sourceRevision: string;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  items: GrindingPlanningBoardItem[];
}

export interface GrindingPlanningBoardResourceOrderResponse extends GrindingPlanningBoardLaneWriteResult {
  testBars?: GrindingPlanningBoardTestBar[];
  sourceRevision: string;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  items: GrindingPlanningBoardItem[];
}

export interface GrindingPlanningBoardSeibanOrderRequest {
  expectedUncheckedFseibans?: string[];
  sourceRevision: string;
  fseibans: string[];
}

export interface GrindingPlanningBoardSeibanChecksRequest {
  expectedUncheckedFseibans?: string[];
  sourceRevision: string;
  uncheckedFseibans: string[];
}

export interface GrindingPlanningBoardSeibanChecksResponse {
  sourceRevision: string;
  uncheckedFseibans: string[];
}

export interface GrindingPlanningBoardResourceCapacityRequest {
  resourceCd: string;
  dailyHours?: GrindingPlanningBoardResourceDailyHours;
  runsThroughBreaks?: boolean;
  unitSplitEnabled?: boolean | null;
}

export interface GrindingPlanningBoardArrivalRequest {
  dueSource?: 'excel' | 'scaw';
  itemId: string;
  itemRevision: string;
  overrideVersion?: number;
}

export interface GrindingPlanningBoardFirstProcessArrivalRequest extends GrindingPlanningBoardArrivalRequest {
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
export interface SessakuPiecesSplitRequest {
  dueSource?: 'excel' | 'scaw';
  parentItemId: string;
  targetPieceId?: string;
  quantities: number[];
  expectedPieceSetVersion: number;
  itemRevision: string;
}
export interface SessakuPiecesMergeRequest {
  dueSource?: 'excel' | 'scaw';
  parentItemId: string;
  pieceIds: string[];
  expectedPieceSetVersion: number;
  itemRevisions: Record<string, string>;
}
export interface SessakuPieceOpSplitRequest {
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
  itemId?: string;
  dueSource?: 'excel' | 'scaw';
  intent: 'complete' | 'incomplete';
  expectedPieceSetVersion: number;
  itemRevision: string;
}
export interface SessakuPiecesMutationResponse {
  /** 変更前の ID（選択を外すためのもの） */
  affectedItemIds?: string[];
  parentItemId: string;
  pieceSetVersion: number;
  quantityWarning: SessakuPieceQuantityWarning | null;
  pieces: GrindingPlanningBoardItem[];
  parentIsCompleted: boolean;
  sourceRowId: string;
}
export interface KioskSameModelResourceGroupsRequest {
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
  expectedMinutes?: GrindingPlanningBoardResourcePartMinutesSnapshot | null;
}
export interface SessakuPiecesAutoUnitSplitResponse {
  splitCount: number;
  skippedCount: number;
  hasMore: boolean;
}
export type SessakuPieceOpCompletionRequest = SessakuPieceCompletionRequest;
