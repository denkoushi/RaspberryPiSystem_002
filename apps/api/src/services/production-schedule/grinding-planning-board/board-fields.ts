import type { GrindingPlanningBoardFields, GrindingPlanningBoardItem, GrindingPlanningBoardResponse } from '@raspi-system/shared-types';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { isMachineSectionAssigned } from '../d-schedule-minutes/machine-section-assignee.js';
import type { PlanningSnapshotPayload, PlanningState } from './shared.js';
import { boardRevision } from './state.js';

type BoardRequest = Pick<GrindingPlanningBoardResponse, 'siteKey' | 'category' | 'view' | 'dueSource'> & { includePieces?: boolean; includeLoad?: boolean };

/** The board-wide part of a response, in response order; `items` keeps its place among the keys. */
export async function boardFields<T extends GrindingPlanningBoardItem[] | undefined>(params: BoardRequest, payload: PlanningSnapshotPayload,
  { stateForRead, order, selected }: { stateForRead: PlanningState; order: string[]; selected: string[] },
  items: T): Promise<GrindingPlanningBoardFields & { items: T }> {
  const minutes = await prisma.productionScheduleDScheduleMinutes.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: { in: order } },
    select: { fseiban: true, assignees: true, assigneesKnown: true }
  });
  const nonMachine = new Set(minutes.filter((row) => row.assigneesKnown && !isMachineSectionAssigned(row.assignees)).map((row) => row.fseiban));
  const excelNonMachineFseibans = order.filter((fseiban) => nonMachine.has(fseiban));
  const processView = ({ seibanOrder, uncheckedFseibans, alternatePartKeys, alternateRows }: PlanningState['processStates']['grinding']) =>
    ({ registeredFseibans: seibanOrder, uncheckedFseibans, alternatePartKeys, alternateRows });
  return {
    ...(params.includePieces ? { pieceCapabilities: { createEnabled: process.env.SESSAKU_PIECES_CREATE_ENABLED === 'true', includePieces: true } } : {}),
    siteKey: params.siteKey,
    category: params.category,
    view: params.view,
    sourceRevision: boardRevision(stateForRead),
    boardVersion: stateForRead.version,
    registeredFseibans: order,
    plantRegisteredFseibans: payload.plantRegisteredFseibans, excelNonMachineFseibans,
    uncheckedFseibans: stateForRead.uncheckedFseibans,
    alternatePartKeys: stateForRead.alternatePartKeys,
    alternateRows: stateForRead.alternateRows,
    processStates: {
      grinding: processView(stateForRead.processStates.grinding),
      cutting: processView(stateForRead.processStates.cutting)
    },
    seibanOrder: selected,
    resources: payload.resources,
    resourceCategories: payload.resourceCategories,
    dueSource: params.dueSource ?? 'excel',
    items,
    laneRevisions: payload.laneRevisions, testBars: payload.testBars ?? [],
    nextTestBarSequence: payload.nextTestBarSequence ?? 1,
    ...(params.category === 'cutting' ? { enteredOrderSupported: true as const } : {}),
    ...(params.includeLoad !== false ? {} : { loadDeferred: true }),
    load: payload.load,
    unknownRequiredMinutesCount: payload.unknownRequiredMinutesCount,
    seibanProgress: payload.seibanProgress,
    machineNames: payload.machineNames ?? {},
  };
}
