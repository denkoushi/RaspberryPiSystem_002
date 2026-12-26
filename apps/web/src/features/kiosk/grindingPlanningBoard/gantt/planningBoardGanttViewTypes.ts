import type { PlanningBoardAllocation } from '../types';
import type { PlanningBoardTestBarControls } from '../usePlanningBoardTestBars';
import type { EnteredOrderAction } from './planningBoardEnteredOrder';
import type { ForwardMove, ForwardReorder , ForwardDragPreview } from './PlanningBoardForwardGanttRow';
import type { GanttBar, GanttLayout } from './planningBoardGanttLayout';
import type { PlanningBoardGanttRowProps } from './PlanningBoardGanttRow';
import type { GrindingPlanningBoardResponse, GrindingPlanningBoardBar , GrindingPlanningBoardResourceMinutesResponse, GrindingPlanningBoardResourceMinutesSourceRequest, GrindingPlanningBoardItem, GrindingPlanningBoardResourceDailyHours } from '@raspi-system/shared-types';

export type PlanningBoardGanttCapacity = {
  runsThroughBreaks?: ReadonlySet<string>;
  onBreaksChange?: (resourceCds: string | readonly string[], runsThroughBreaks: boolean, dailyHours?: GrindingPlanningBoardResourceDailyHours) => void;
  dailyHoursByResource: Readonly<Record<string, GrindingPlanningBoardResourceDailyHours>>;
  capacityPending: boolean; capacityError: boolean;
  onCapacityChange: (resourceCds: string | readonly string[], dailyHours: GrindingPlanningBoardResourceDailyHours, runsThroughBreaks?: boolean) => void;
};

export type PlanningBoardGanttResourceMove = {
  onResourceReorder?: ForwardReorder;
  onResourceMove?: ForwardMove;
  onShelfReturn?: (item: GrindingPlanningBoardItem) => boolean;
  canMoveResource?: (item: GrindingPlanningBoardItem, resource: string) => boolean;
};

export type PlanningBoardGanttMinutes = {
  resourceMinutesItems?: readonly GrindingPlanningBoardItem[]; resourceMinutes?: GrindingPlanningBoardResourceMinutesResponse;
  minutesPending?: boolean; minutesError?: boolean;
  onMinutesSourceChange?: (payload: GrindingPlanningBoardResourceMinutesSourceRequest[]) => void;
};

export type PlanningBoardEnteredOrder = {
  only: boolean;
  change: (only: boolean) => void;
  commit: (action: EnteredOrderAction, reveal?: (ids: string[]) => void) => boolean;
};

export type EnteredGanttDrag = {
  only: boolean;
  idsFor: (itemId: string) => ReadonlySet<string> | undefined;
  finish: (itemId: string, ids: ReadonlySet<string> | undefined, drop: ForwardDragPreview['drop'], x: number, y: number) => boolean;
};

export type PlanningBoardGanttProps = Pick<PlanningBoardGanttRowProps, 'completionPendingItemIds' | 'pieceDisabled' | 'disabled' | 'dragDisabled' | 'onDueDrop' | 'selectedItemIds' | 'resourceView'> & {
  capacity: PlanningBoardGanttCapacity;
  enteredOrder?: PlanningBoardEnteredOrder;
  resourceMove?: PlanningBoardGanttResourceMove;
  testBarControls?: PlanningBoardTestBarControls;
  testBarCreationEnabled?: boolean;
  onTestBarAdd?: () => void;
  testBarInsertionMarkers?: {
    resources: readonly string[];
    choose: (resource: string, after?: GrindingPlanningBoardBar) => void;
  };
  onTestBarAnchorChange?: (item: GrindingPlanningBoardBar | null) => void;
  onClearSelection?: () => void;
  onClearChain?: () => void;
  onToggleItem: (item: GrindingPlanningBoardBar, selected: boolean) => void;
  onCompleteToggle?: (item: GrindingPlanningBoardBar, intent: 'complete' | 'incomplete') => void;
  mount?: PlanningBoardMount;
  onChainPartChange?: (fseiban: string | null) => void;
  chainItems?: readonly GrindingPlanningBoardItem[];
  chainAllocation?: PlanningBoardAllocation;
  minutes?: PlanningBoardGanttMinutes;
  valueSheetOpen?: boolean; onToggleValueSheet?: (resourceCd?: string) => void;
  resourceLanes?: readonly string[];
  onUnitSplitChange?: (resourceCd: string, enabled: boolean) => void;
  unitSplitAvailable?: (resourceCd: string) => boolean;
  unitSplitEnabledByResource?: Readonly<Record<string, boolean>>;
  onSelectedBarResource?: (resource: string) => void;
  capacityLoaded?: boolean;
  machineSelectionLocked?: boolean;
  machineSelectionLabel?: string;
  resourceHeadContainer?: HTMLElement | null;
  shelfResourceActionsContainer?: HTMLElement | null;
  valueSheetContainer?: HTMLElement | null;
  sharedValueSheetOpen?: boolean;
  chainOwner?: string | null;
  onChainFocus?: (resource: string) => void;
  sharedChainTop?: number | null;
  sharedChainHeight?: number;
  onChainTopChange?: (resource: string, top: number | null, height: number) => void;
  machineModeButtonRef?: (button: HTMLButtonElement | null) => void;
  hideResourceHead?: boolean;
  machineMode?: 1 | 2;
  twoMachineDisabled?: boolean;
  onMachineModeChange?: (mode: 1 | 2) => void;
  fillHeightEligible?: boolean;
  category?: 'grinding' | 'cutting' | 'all';
  resourceCategories?: GrindingPlanningBoardResponse['resourceCategories'];
  fitPane?: boolean; onNavigateBar?: (bar: GanttBar) => boolean;
  singleResourceCd?: string | null;
  singleResourcePickerOpen?: boolean;
  onOpenSingleResourcePicker?: (anchor: HTMLElement) => void;
  onSingleResourceChange?: (resource: string | null) => void;
  resourceOrderPending?: boolean;
  onArrivalChange?: (item: GrindingPlanningBoardItem, recorded: boolean) => Promise<boolean>;
  onFirstProcessArrivalChange?: (item: GrindingPlanningBoardItem, state: NonNullable<GrindingPlanningBoardItem['firstProcessState']> | null) => Promise<boolean>;
  arrivalPending?: boolean;
  arrivalError?: boolean;
  pinMode?: boolean;
  onTogglePin?: (item: GrindingPlanningBoardItem) => void;
  colorBySeiban?: boolean;
  focusedSeiban: string | null;
  onFocusedSeibanChange: (seiban: string | null) => void;
  sharedSeibanLegend?: boolean;
  seibanOrder?: readonly string[];
  layout: GanttLayout;
  foldedRange?: import('./usePlanningBoardGanttLayout').FoldedRange;
  scale: number;
  /** Changes each time a scale button is pressed, so the chart returns to today even on the current scale. */
  homeKey?: number;
  resourceNameMap: Record<string, string[]>;
  /** Device-local lane order key, shared with the resource list panes. */
  preferenceScope?: string;
};
export type PlanningBoardGanttHandle = { scrollToNextOverlap: () => void; scrollToNextLate: () => void; scrollToItem: (itemId: string) => boolean };
/** Mount (取り付け) actions made by usePlanningBoardCompletion and used by the chain strip. */
export type PlanningBoardMountActions = {
  toggle: (item: GrindingPlanningBoardItem, resourceCd: string) => void;
  setPallet: (item: GrindingPlanningBoardItem, resourceCd: string, palletNo: number) => void;
  shiftHead?: (item: GrindingPlanningBoardBar, countingStartedAt: string) => void;
};
export type PlanningBoardMount = PlanningBoardMountActions & { disabled: boolean;
  /** Gate for shiftHead; unlike `disabled` it stays open while queued writes save, so moves can follow each other. */
  shiftDisabled?: boolean };
