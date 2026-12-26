import type {
  ProductionScheduleSameModelMinutesConflictDetails,
  GrindingPlanningBoardResourceMinutesSourceRequest,
  GrindingPlanningBoardResourceCapacityRequest,
  KioskSameModelResourceGroupsRequest,
  GrindingPlanningBoardDueScopeRequest,
  GrindingPlanningBoardTestBarCreateRequest,
  GrindingPlanningBoardTestBarMutationRequest,
  PlanningPairRecord,
  PlanningPairMembership,
  PlanningPairWrite,
  GrindingPlanningBoardResourceMoveRequest,
  GrindingPlanningBoardPlacementsRequest,
  GrindingPlanningBoardOverridesRequest,
  GrindingPlanningBoardSeibanChecksRequest,
  GrindingPlanningBoardSeibanOrderRequest,
  GrindingPlanningBoardArrivalRequest,
  GrindingPlanningBoardFirstProcessArrivalRequest,
  GrindingPlanningBoardMountTimingRequest,
  GrindingPlanningBoardPinsRequest,
  GrindingPlanningBoardRankRequest,
  GrindingPlanningBoardResourceOrderRequest,
  GrindingPlanningBoardResourceOrderBulkRequest,
  GrindingPlanningBoardItemReference,
  SessakuPiecesSplitRequest,
  SessakuPiecesMergeRequest,
  SessakuPieceCompletionRequest,
  SessakuPieceOpCompletionRequest,
  SessakuPieceOpsConfigureRequest,
  SessakuPieceOpsClearRequest,
  SessakuPieceOpSplitRequest,
  SessakuPieceOpMergeRequest,
  GrindingPlanningBoardResourcePartMinutesRequest
} from '../common/production-schedule-grinding-planning-board-write.js';
import type {
  GrindingPlanningBoardCategory, GrindingPlanningBoardScheduleSource, GrindingPlanningBoardLaneRevisions,
  ProductionScheduleSameModelResourceGroup
} from '../common/production-schedule-grinding-planning-board.js';
import type { PlanningBoardConflictDetails } from '../planning-board-conflict.js';


export type PlanningBoardPieceRequest =
  | { operationType: 'piece/split'; payload: SessakuPiecesSplitRequest & { parentItemId: string; fhincd: string; pieceId?: string; opNo?: number } }
  | { operationType: 'piece/merge'; payload: SessakuPiecesMergeRequest & { parentItemId: string; fhincd: string; pieceId?: string; opNo?: number } }
  | { operationType: 'piece/completion'; payload: SessakuPieceCompletionRequest & { parentItemId: string; fhincd: string; pieceId: string; opNo?: number } }
  | { operationType: 'piece/op-completion'; payload: SessakuPieceOpCompletionRequest & { parentItemId: string; fhincd: string; pieceId: string; opNo: number } }
  | { operationType: 'piece/ops-configure'; payload: SessakuPieceOpsConfigureRequest & { parentItemId: string; fhincd: string; pieceId?: string; opNo?: number } }
  | { operationType: 'piece/ops-clear'; payload: SessakuPieceOpsClearRequest & { parentItemId: string; fhincd: string; pieceId?: string; opNo?: number } }
  | { operationType: 'piece/ops-split'; payload: SessakuPieceOpSplitRequest & { parentItemId: string; fhincd: string; pieceId?: string; opNo?: number } }
  | { operationType: 'piece/ops-merge'; payload: SessakuPieceOpMergeRequest & { parentItemId: string; fhincd: string; pieceId?: string; opNo?: number } }
  | { operationType: 'resource-minutes/value'; payload: GrindingPlanningBoardResourcePartMinutesRequest & Required<Pick<GrindingPlanningBoardResourcePartMinutesRequest, 'expectedMinutes' | 'expectedOpIds'>> };

export const PLANNING_BOARD_LOCAL_OPERATION_TYPES = ['resource-order/bulk', 'resource-order', 'rank', 'pins',
  'resource-move', 'placements', 'overrides', 'seiban-checks', 'seiban-order', 'arrival', 'first-process-arrival', 'mount-timing', 'completion',
  'due-scope', 'test-bar/create', 'test-bar/delete', 'test-bar/restore', 'test-bar/completion', 'test-bar/mount',
  'test-bar/minutes', 'test-bar/name', 'pair/create', 'pair/delete',
  'piece/split', 'piece/merge', 'piece/completion', 'piece/op-completion', 'piece/ops-configure', 'piece/ops-clear', 'piece/ops-split', 'piece/ops-merge', 'resource-minutes/value', 'resource-minutes/source', 'resource-capacity', 'same-model-resource-groups'] as const;
// 台帳の保持期間は再送期限以上であること（重複排除が切れた操作の二重適用を防ぐ単一参照源）
export const PLANNING_BOARD_OPERATION_LEDGER_RETENTION_DAYS = 30;
export const PLANNING_BOARD_OPERATION_LEDGER_RETENTION_MS = PLANNING_BOARD_OPERATION_LEDGER_RETENTION_DAYS * 86_400_000;
export type PlanningBoardLocalOperationType = typeof PLANNING_BOARD_LOCAL_OPERATION_TYPES[number];
export type PlanningBoardOperationState = 'pending' | 'sending' | 'conflict' | 'failed';
export type PlanningBoardExpectedVersions = {
  expectedSettingsVersion?: number;
  expectedPieceSetVersion?: number;
  expectedItemRevisions?: Record<string, string>;
  expectedOpIds?: string[];
  expectedMinutes?: GrindingPlanningBoardResourcePartMinutesRequest['expectedMinutes'];
  sourceRevision?: string;
  sourceGenerationToken?: string;
  scopeRevision?: string;
  expectedMemberships?: PlanningPairMembership[];
  expectedManualArrivalDate?: string | null;
  expectedFirstProcessState?: GrindingPlanningBoardFirstProcessArrivalRequest['state'];
  expectedSeibanOrder?: string[];
  expectedAlternatePartKeys?: string[];
  expectedUncheckedFseibans?: string[];
  expectedCountingStartedAt?: string;
  expectedCompleted?: boolean;
  expectedMountedResourceCd?: string | null;
  items: GrindingPlanningBoardItemReference[];
  laneRevisions?: GrindingPlanningBoardLaneRevisions;
};
export type PlanningBoardAdvancedRequest =
  | { operationType: 'due-scope'; payload: GrindingPlanningBoardDueScopeRequest & { fseiban: string; inheritedDueDate?: string | null; scopeDates?: Record<string, string | null> } }
  | { operationType: 'pair/create'; payload: PlanningPairRecord & Required<PlanningPairWrite> }
  | { operationType: 'pair/delete'; payload: { id: string } & Required<PlanningPairWrite> }
  | { operationType: 'test-bar/create'; payload: GrindingPlanningBoardTestBarCreateRequest & { tempId: string } }
  | { operationType: 'test-bar/delete' | 'test-bar/restore' | 'test-bar/completion' | 'test-bar/mount' | 'test-bar/minutes' | 'test-bar/name';
      payload: GrindingPlanningBoardTestBarMutationRequest & { id: string; intent?: 'complete' | 'incomplete' | 'mount' | 'unmount' } };
export type PlanningBoardSettingsRequest =
  | { operationType: 'resource-minutes/source'; payload: GrindingPlanningBoardResourceMinutesSourceRequest & { expectedSettingsVersion: number } }
  | { operationType: 'resource-capacity'; payload: GrindingPlanningBoardResourceCapacityRequest & { expectedSettingsVersion: number } }
  | { operationType: 'same-model-resource-groups'; payload: KioskSameModelResourceGroupsRequest & { expectedSettingsVersion: number } };
export type PlanningBoardOperationRequest = PlanningBoardSettingsRequest | PlanningBoardPieceRequest | PlanningBoardAdvancedRequest
  | { operationType: 'placements'; moveKey?: string; restoresMove?: string; payload: GrindingPlanningBoardPlacementsRequest }
  | { operationType: 'resource-move'; moveKey?: string; payload: GrindingPlanningBoardResourceMoveRequest }
  | { operationType: 'overrides'; moveKey?: string; restoresMove?: string; payload: GrindingPlanningBoardOverridesRequest }
  | { operationType: 'seiban-checks'; payload: GrindingPlanningBoardSeibanChecksRequest }
  | { operationType: 'seiban-order'; payload: GrindingPlanningBoardSeibanOrderRequest & { addByDueDate?: boolean } }
  | { operationType: 'arrival'; payload: GrindingPlanningBoardArrivalRequest & { recorded: boolean } }
  | { operationType: 'first-process-arrival'; payload: GrindingPlanningBoardFirstProcessArrivalRequest }
  | { operationType: 'mount-timing'; payload: GrindingPlanningBoardMountTimingRequest }
  | { operationType: 'completion'; payload: GrindingPlanningBoardArrivalRequest & { laneCategory?: GrindingPlanningBoardCategory; omitLaneRevisions?: boolean; rowId: string; intent: 'complete' | 'incomplete'; expectedCompleted: boolean; overrideVersion: number } }
  | { operationType: 'rank'; payload: GrindingPlanningBoardRankRequest }
  | { operationType: 'pins'; payload: GrindingPlanningBoardPinsRequest }
  | { operationType: 'resource-order'; payload: GrindingPlanningBoardResourceOrderRequest }
  | { operationType: 'resource-order/bulk'; payload: GrindingPlanningBoardResourceOrderBulkRequest };

export type PlanningBoardOperationScope = {
  devicePartition: string;
  siteKey: string;
  plant: string;
  scheduleSource: GrindingPlanningBoardScheduleSource;
  category: GrindingPlanningBoardCategory;
};

export type PlanningBoardOperation = PlanningBoardOperationScope & PlanningBoardOperationRequest & {
  schemaVersion: 1;
  operationId: string;
  sequence: number;
  targetIds: string[];
  expected: PlanningBoardExpectedVersions;
  dependencyIds: string[];
  state: PlanningBoardOperationState;
  sameModelConflict?: ProductionScheduleSameModelMinutesConflictDetails;
  previousGroups?: ProductionScheduleSameModelResourceGroup[];
  conflict?: PlanningBoardConflictDetails;
  error?: string;
  createdAt: number;
  updatedAt: number;
  attempts: number;
  retryAt?: number;
  firstSentAt?: number;
  resolutionReason?: string;
  originalOperationId?: string;
  comparisons?: { key: string; accepted: boolean; operatedAt: number | null; serverTime: number | null }[];
  unreadableCount?: number;
  rebuildCount?: number;
  /** What a seiban-checks edit changed. Kept because its full lists are rewritten as earlier edits are saved. */
  checkChanges?: { unchecked: string[]; checked: string[] };
  operatedAt?: number;
  stamp?: { page: string; tick: number };
};
