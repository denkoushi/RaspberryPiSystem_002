import type { AlternateRows } from '../planning-board-alternate-rows.js';

export const PLANNING_BOARD_MAX_DUE_OFFSET_DAYS = 3650;
/** Items one resource-order or resource-move request may carry for a single resource (a busy cutting machine can hold several hundred). */
export const GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT = 2000;
/** Items per board page after the first. Each page repeats the per-board data and queries, so few large pages load a board of about 10,000 items faster than many small ones. */
export const GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE = 3840;

/** 一覧を分けるかたまりの鍵。製番の無い行は、行の番号。 */
export const planningBoardChunkKey = (item: { fseiban: string; itemId: string }) => item.fseiban || item.itemId;
export const PLANNING_BOARD_VERSION_LIMIT = 2 ** 48;
/** かたまりの版は、行の版(48ビット)の合計。足す順によらないので、ページごとの合計を足しても同じになる。 */
export const addPlanningBoardVersion = (sum: number, version: number) => (sum + version) % PLANNING_BOARD_VERSION_LIMIT;
export const GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ID_LIMIT = 20_000;
/** Items one overrides request may change, such as bars that an automatic reorder moves to another resource. */
export const GRINDING_PLANNING_BOARD_OVERRIDE_ITEM_LIMIT = 2000;
export const GRINDING_PLANNING_BOARD_BLINK_DISMISS_ITEM_LIMIT = 1000;

/** キオスク研削順位ボードのページ専用API契約。既存順位ボードの順位・割当とは別管理。 */
export type GrindingPlanningBoardView = 'seiban' | 'resource';
export const GRINDING_PLANNING_BOARD_PROCESSES = ['grinding', 'cutting'] as const;
export type GrindingPlanningBoardProcess = (typeof GRINDING_PLANNING_BOARD_PROCESSES)[number];
export type GrindingPlanningBoardCategory = GrindingPlanningBoardProcess | 'all';
export const GRINDING_PLANNING_BOARD_SCHEDULE_SOURCES = ['general', 'dCompany', 'both'] as const;
export type GrindingPlanningBoardScheduleSource = (typeof GRINDING_PLANNING_BOARD_SCHEDULE_SOURCES)[number];

export interface GrindingPlanningBoardProcessChipsRequest {
  parts: Array<{ fseiban: string; productNo: string; fhincd: string }>;
  /** Version of the last response; send an empty string to start receiving versions. */
  version?: string;
}

export interface GrindingPlanningBoardProcessChipsResponse {
  /** Trimmed fseiban, productNo, fhincd joined with NUL. */
  chipsByPartKey: Record<string, Array<{
    rowId: string;
    resourceCd: string;
    resourceNames?: string[];
    isCompleted: boolean;
  }>>;
  /** Present only when the request carried a version. */
  version?: string;
}

export interface GrindingPlanningBoardProcessChipsUnchangedResponse {
  unchanged: true;
  version: string;
}

export type GrindingPlanningBoardDueScope =
  | { kind: 'seiban' }
  | { kind: 'processing'; processingType: string };

export interface GrindingPlanningBoardDueDetailProcess {
  rowId: string;
  resourceCd: string;
  resourceNames?: string[];
  processOrder: number | null;
  isCompleted: boolean;
}

export interface GrindingPlanningBoardDueDetailPart {
  productNo: string;
  fhincd: string;
  fhinmei: string;
  note: string | null;
  processCount: number;
  totalRequiredMinutes: number;
  processingType: string | null;
  processingPriority: number;
  completedProcessCount: number;
  totalProcessCount: number;
  actualPerPieceMinutes: number | null;
  actualEstimatedMinutes: number;
  actualCoverageRatio: number;
  processes: GrindingPlanningBoardDueDetailProcess[];
  currentPriorityRank: number | null;
  suggestedPriorityRank: number;
  plannedQuantity?: number | null;
  plannedStartDate?: string | null;
  plannedEndDate?: string | null;
  effectiveDueDate?: string | null;
  effectiveDueDateSource?: 'manual' | 'csv' | null;
}

export interface GrindingPlanningBoardDueDetail {
  fseiban: string;
  machineName: string | null;
  dueDate: string | null;
  parts: GrindingPlanningBoardDueDetailPart[];
  processingTypeDueDates?: Array<{ processingType: string; dueDate: string | null }>;
}

export interface GrindingPlanningBoardDueScopeSnapshot {
  cleared?: Pick<GrindingPlanningBoardDueDetail, 'dueDate' | 'processingTypeDueDates'>;
  protectedProcessingTypes?: string[];
  original: GrindingPlanningBoardDueDetail;
  alternate: GrindingPlanningBoardDueDetail;
  sourceGenerationToken: string;
  scopeRevision: string;
}

export type GrindingPlanningBoardSpecialDueKind = 'today' | 'overnight';

export interface GrindingPlanningBoardSpecialDue {
  kind: GrindingPlanningBoardSpecialDueKind;
  expiresAt: string;
}

export type GrindingPlanningBoardItemKind = 'row' | 'piece';

/**
 * 材料（鋳物・鋼材など）の入荷状況。購買CSV `FKOBAIST` 由来。
 * received=全数入荷済 / partial=一部入荷済 / ordered=注文済・未入荷 / unordered=未発注。
 */
export type MaterialArrivalStatus = 'received' | 'partial' | 'ordered' | 'unordered';
export type MaterialArrivalBasis = 'material' | 'part';

export interface GrindingPlanningBoardItem {
  mountedResourceCd?: string | null;
  mountedPalletNo?: number | null;
  countingStartedAt?: string | null;
  /** Read-only status-mail process absent from the schedule CSV. */
  standardHoursMissing?: boolean;
  itemId: string;
  kind: GrindingPlanningBoardItemKind;
  itemRevision: string;
  version: number;
  sourceRowId: string;
  parentItemId?: string;
  pieceId?: string;
  sourcePieceId?: string;
  sourceItemId?: string;
  opSplitSourceResourceCd?: string | null;
  opRange?: { fromOpNo: number; toOpNo: number } | null;
  isLaterProcess?: boolean;
  piecePosition?: number;
  pieceSetVersion?: number;
  quantity?: number;
  parentPlannedQuantity?: number | null;
  quantityWarning?: SessakuPieceQuantityWarning | null;
  manualIsCompleted?: boolean;
  unitRequiredMinutes?: number | null;
  setupMinutes?: number;
  ops?: GrindingPlanningBoardResourcePartOpMinutes[];
  completedOpNos?: number[];
  fseiban: string;
  fhincd: string;
  fhinmei: string | null;
  machineName: string | null;
  productNo: string;
  processOrder: string;
  originalResourceCd: string | null;
  effectiveResourceCd: string | null;
  originalDueDate: string | null;
  effectiveDueDate: string | null;
  originalRank: number | null;
  alternateRank: number | null;
  specialDue?: GrindingPlanningBoardSpecialDue | null;
  orderPinned?: boolean;
  entered?: boolean;
  plannedQuantity: number | null;
  requiredMinutes: number | null;
  requiredMinutesKnown: boolean;
  originalRequiredMinutes: number | null;
  ownRequiredMinutes: number | null;
  /** Effective own-source minutes by destination. Other machines use the original minutes. */
  ownRequiredMinutesByResource?: Record<string, number>;
  requiredMinutesSource: GrindingPlanningBoardRequiredMinutesSource;
  isCompleted: boolean;
  lslhSurface: boolean;
  /** LSLH の工程より後の工程（戻ってからの再研削など）。処理出しの対象にしない。 */
  afterLslhSurface?: boolean;
  /** 次の LSLH の工程の処理先（部署マスタの名前）。 */
  sendOutDestinationName?: string;
  arrived?: boolean;
  waitingForPair?: boolean;
  /** The paired part code, set when the kiosk can recompute waitingForPair from its own list. */
  pairPartCode?: string;
  isFirstProcess?: boolean;
  firstProcessState?: GrindingPlanningBoardFirstProcessState;
  manualArrivalDate?: string | null;
  /** 手押しの着を取り消したときの着。 */
  arrivedWithoutManual?: boolean;
  completionSource?: 'manual' | 'import' | null;
  completedAt?: string | null;
  completionBlinking?: boolean;
  completionBlinkCreatedAt?: string;
  progress: { completed: number; total: number; quantityKnown: boolean };
  /** 材料の購買行が無い部品は null / 省略 */
  materialArrivalStatus?: MaterialArrivalStatus | null;
  materialArrivalBasis?: MaterialArrivalBasis;
  placement?: { shelves: { shelfCodeRaw: string; label: string; placedAt: string }[] } | null;
}

/** CSV・製番・品番を持たない独立した加工棒。 */
export interface GrindingPlanningBoardTestBar {
  mountedResourceCd?: string | null;
  mountedPalletNo?: number | null;
  countingStartedAt?: string | null;
  kind: 'test';
  itemId: string;
  itemRevision: string;
  version: number;
  sequence: number;
  partName: string | null;
  name: string;
  resourceCd: string;
  minutes: number;
  alternateRank: number;
  isCompleted: boolean;
  completedAt: string | null;
  deletedAt: string | null;
}
export type GrindingPlanningBoardBar = GrindingPlanningBoardItem | GrindingPlanningBoardTestBar;

export const isEnteredPlanningBoardBar = (item: GrindingPlanningBoardBar): boolean =>
  item.kind === 'test' || item.entered === true;

/** 並びのうち最初の「数える対象の棒」(投入済み・任意のガント、またはこの機械に段取マークがある棒)。未投入で段取マークも無い棒は飛ばす。 */
// 数える対象を変えるときは、候補だけを読む API の readHeads(mount-auto-completion.ts)も直す。
export const firstCountingPlanningBoardBar = <T extends GrindingPlanningBoardBar>(lane: readonly T[], isMounted: (item: T) => boolean): T | undefined =>
  lane.find((item) => isEnteredPlanningBoardBar(item) || isMounted(item));

export const laneHasEnteredPiece = (lane: readonly GrindingPlanningBoardBar[]): boolean =>
  lane.some((item) => item.kind !== 'test' && isEnteredPlanningBoardBar(item));

/** テスト加工が入る並びの帯と、その帯の始まる位置。 */
export function planningBoardTestBarBand(lane: readonly GrindingPlanningBoardBar[]) {
  const enteredFirst = laneHasEnteredPiece(lane);
  return { enteredFirst, testBand: enteredFirst ? '' : null, unbandedStart: enteredFirst ? 0 : lane.filter((item) => planningBoardRankBand(item) != null).length };
}

/** Empty string is the rank band ahead of ISO special-due expiries and the unbanded tail. */
export const planningBoardRankBand = (item: GrindingPlanningBoardBar, enteredFirst = false): string | null =>
  enteredFirst && isEnteredPlanningBoardBar(item) ? '' : item.kind === 'test' ? null : item.specialDue?.expiresAt ?? null;

/** Null sorts last; the empty entered band sorts first. */
export const compareNullableIsoDate = (left: string | null, right: string | null): number =>
  left === right ? 0 : left == null ? 1 : right == null ? -1 : left.localeCompare(right);

export interface GrindingPlanningBoardLoad {
  resourceCd: string;
  originalItemCount: number;
  alternateItemCount: number;
  originalRequiredMinutes: number | null;
  alternateRequiredMinutes: number | null;
  unfinishedItemCount: number;
  requiredMinutes: number | null;
  unknownItemCount: number;
  originalUnknownItemCount: number;
  alternateUnknownItemCount: number;
}

export interface GrindingPlanningBoardLoadResponse {
  load: GrindingPlanningBoardLoad[];
  unknownRequiredMinutesCount: number;
}

/** SHA-256 revisions keyed by effective resource CD. */
export type GrindingPlanningBoardLaneRevisions = Record<string, string>;

/**
 * Key of one lane in GrindingPlanningBoardLaneRevisions. The API and the kiosk must build it
 * the same way, or every save to that lane is rejected as stale (409). Mirrors the DB function
 * planning_board_lane_resource_cd().
 */
export const grindingPlanningBoardLaneKey = (resource: string | null | undefined): string =>
  resource?.trim().toUpperCase() || '未設定';

export interface GrindingPlanningBoardResponse {
  dueSource?: 'excel' | 'scaw';
  pieceCapabilities?: { createEnabled: boolean; includePieces: boolean };
  siteKey: string;
  category: GrindingPlanningBoardCategory;
  view: GrindingPlanningBoardView;
  sourceRevision: string;
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
  boardVersion: number;
  registeredFseibans: string[];
  /** Registered order restricted to the selected plant for the seiban drawer. */
  plantRegisteredFseibans?: string[];
  excelNonMachineFseibans?: string[];
  processStates?: Record<GrindingPlanningBoardProcess, {
    registeredFseibans: string[];
    uncheckedFseibans: string[];
    alternatePartKeys: string[];
    alternateRows?: AlternateRows;
  }>;
  uncheckedFseibans: string[];
  /** JSON-encoded [fseiban, fhincd, productNo, resourceCd] tuples. */
  alternatePartKeys?: string[];
  alternateRows?: AlternateRows;
  seibanOrder: string[];
  resources: string[];
  resourceCategories?: Record<string, 'grinding' | 'cutting'>;
  items: GrindingPlanningBoardItem[];
  testBars?: GrindingPlanningBoardTestBar[];
  nextTestBarSequence?: number;
  enteredOrderSupported?: true;
  load: GrindingPlanningBoardLoad[];
  unknownRequiredMinutesCount: number;
  loadDeferred?: boolean;
  seibanProgress: Record<string, { completed: number; total: number }>;
  /** 登録済み製番すべての機種表示名（その区分に工程が無い製番も含む） */
  machineNames?: Record<string, string | null>;
  snapshotId: string;
  nextCursor: string | null;
  boardVersions?: {
    chunkCount: number;
    parts: { index: number; sum: number; fseibans: string[] }[];
    fieldVersions?: Record<string, string>;
  };
}

/** 製番登録ペインに表示する、期間内の製番候補。 */
export interface GrindingPlanningBoardSeibanCandidate {
  fseiban: string;
  machineName: string | null;
  dueDate: string;
  completedProcessCount: number;
  totalProcessCount: number;
  isCompleted: boolean;
}

export interface GrindingPlanningBoardSeibanCandidatesResponse {
  today: string;
  rangeStart: string;
  rangeEnd: string;
  completionFilter: 'all' | 'incomplete';
  candidates: GrindingPlanningBoardSeibanCandidate[];
}

/** ガント表示で棒の長さを決める、資源CDごとの1日あたり稼働時間。サイト共有。 */
export const GRINDING_PLANNING_BOARD_RESOURCE_DAILY_HOURS = [8, 10, 24] as const;
export type GrindingPlanningBoardResourceDailyHours = (typeof GRINDING_PLANNING_BOARD_RESOURCE_DAILY_HOURS)[number];
export const GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS: GrindingPlanningBoardResourceDailyHours = 8;

/** 既定値(8時間)以外が保存された資源CDだけを返す。 */
export interface GrindingPlanningBoardResourceCapacityResponse {
  settingsVersion?: number;
  dailyHoursByResource: Record<string, GrindingPlanningBoardResourceDailyHours>;
  runsThroughBreaksResources: string[];
  /** 021/022 and stored resources; absent 021/022 default to true, other absent resources to false. */
  unitSplitEnabledByResource?: Record<string, boolean>;
}

export type GrindingPlanningBoardFirstProcessState = 'arrived' | 'excluded' | null;

export type SessakuPieceQuantityWarning = 'COMPLETED_QUANTITY_EXCEEDS_PLAN' | 'INVALID_PLANNED_QUANTITY';

export type GrindingPlanningBoardRequiredMinutesSource = 'original' | 'own';
export interface ProductionScheduleSameModelResourceGroup {
  resourceCds: string[];
}
export interface ProductionScheduleSameModelResourceGroupsResponse {
  settingsVersion?: number;
  resourceMinutes?: GrindingPlanningBoardResourceMinutesResponse;
  siteKey: string;
  groups: ProductionScheduleSameModelResourceGroup[];
  resources: Array<{ resourceCd: string; resourceName: string }>;
}
export interface GrindingPlanningBoardResourceMinutesResponse {
  settingsVersion?: number;
  previousSettingsVersion?: number;
  siteKey?: string;
  sameModelResourceGroups?: ProductionScheduleSameModelResourceGroup[];
  ownSourceResourceCds: string[];
  values: Array<{ resourceCd: string; fhincd: string; perUnitMinutes: number; setupMinutes: number; ops?: GrindingPlanningBoardResourcePartOpMinutes[] }>;
  /** Updated row's operations read within the save transaction, in matching order. */
  savedOpIds?: string[];
  savedOpNos?: number[];
  /** Values committed by this save, before the subsequent settings read; null after deletion. */
  savedMinutes?: GrindingPlanningBoardResourcePartMinutesSnapshot | null;
}
export interface GrindingPlanningBoardResourcePartMinutesSnapshot {
  perUnitMinutes: number;
  setupMinutes: number;
  ops: Array<{ opNo: number; minutes: number; setupMinutes: number | null }>;
}

export interface GrindingPlanningBoardResourcePartOpMinutes {
  id?: string;
  setupMinutes?: number | null;
  opNo: number;
  minutes: number;
}

export const isUnitPiece = (item: GrindingPlanningBoardBar): item is GrindingPlanningBoardItem & { kind: 'piece'; unitRequiredMinutes: number } => item.kind === 'piece' && typeof item.unitRequiredMinutes === 'number';
export const ganttRequiredMinutes = (item: GrindingPlanningBoardBar) => item.kind === 'test' ? item.minutes : isUnitPiece(item) ? item.unitRequiredMinutes : item.requiredMinutes;

export function unitSetupMinutesByResource(data?: GrindingPlanningBoardResourceMinutesResponse) {
  const own = new Set(data?.ownSourceResourceCds);
  const result = new Map<string, Map<string, number>>();
  for (const value of data?.values ?? []) {
    if (!own.has(value.resourceCd)) continue;
    let parts = result.get(value.resourceCd);
    if (!parts) result.set(value.resourceCd, parts = new Map<string, number>());
    parts.set(value.fhincd, value.setupMinutes);
  }
  return result;
}

/** Match lane setup accounting in both layouts and machine balancing. */
export function planningBoardUnitSetupMinutes(item: GrindingPlanningBoardBar, previousPart: string | undefined,
  previousPieceId: string | undefined, setupByPart?: ReadonlyMap<string, number>) {
  if (!isUnitPiece(item)) return 0;
  if (previousPart === item.fhincd && !(item.opRange && item.pieceId && previousPieceId === item.pieceId)) return 0;
  return item.opRange ? item.setupMinutes ?? 0 : setupByPart?.get(item.fhincd) ?? 0;
}

export function requiredMinutesUnknown(item: GrindingPlanningBoardBar): boolean {
  if (item.kind === 'test' || isUnitPiece(item)) return false;
  return !item.requiredMinutesKnown || (item.kind === 'piece' ? item.requiredMinutes == null : !item.requiredMinutes);
}

export const PLANNING_BOARD_HEAD_SHIFT_STEP_MINUTES = 5;

export function planningBoardMountMinutes(item: GrindingPlanningBoardItem, setupByPart?: ReadonlyMap<string, number>): number | null {
  const processing = ganttRequiredMinutes(item);
  if (processing == null || requiredMinutesUnknown(item) || item.standardHoursMissing) return null;
  const minutes = processing + planningBoardUnitSetupMinutes(item, undefined, undefined, setupByPart);
  return Number.isFinite(minutes) && minutes > 0 ? minutes : null;
}

export const earliestPlanningBoardCountingStart = (nowMs: number, minutes: number): number =>
  Math.ceil(nowMs - (minutes - PLANNING_BOARD_HEAD_SHIFT_STEP_MINUTES) * 60_000);

export function isPlanningBoardUnitSplitEnabled(resourceCd: string | null, flags?: Readonly<Record<string, boolean>>): boolean {
  if (resourceCd == null) return false;
  const stored = flags && Object.hasOwn(flags, resourceCd) ? flags[resourceCd] : undefined;
  return typeof stored === 'boolean' ? stored : resourceCd === '021' || resourceCd === '022';
}

export interface GrindingPlanningBoardChangesRequest {
  /** 端末が持つかたまりの版(番号順、無い所は '')。 */
  chunkVersions?: string[];
  fieldVersions?: Record<string, string>;
  /** 1回に受け取る棒の目安。省けば 3,840本(GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE)。 */
  maxItems?: number;
}

export type GrindingPlanningBoardFields = Omit<GrindingPlanningBoardResponse, 'items' | 'snapshotId' | 'nextCursor' | 'boardVersions'>;

export interface GrindingPlanningBoardChangesResponse {
  siteKey: string;
  category: GrindingPlanningBoardCategory;
  chunkCount: number;
  chunks: Array<{ index: number; version: string; items: GrindingPlanningBoardItem[] }>;
  fieldVersions: Record<string, string>;
  fields: Partial<GrindingPlanningBoardFields>;
  complete: boolean;
  version?: string;
}
