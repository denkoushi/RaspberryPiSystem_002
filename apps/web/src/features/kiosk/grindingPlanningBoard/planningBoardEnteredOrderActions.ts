import { GRINDING_PLANNING_BOARD_OVERRIDE_ITEM_LIMIT, isEnteredPlanningBoardBar } from '@raspi-system/shared-types';

import { planningBoardLaneOrder } from './gantt/planningBoardAutoOrder';
import { planEnteredOrder } from './gantt/planningBoardEnteredOrder';
import { applyOptimisticOverride, withExpectedMount } from './planningBoardPageModel';
import { resolveGrindingPlanningBoardResource } from './sortGrindingPlanningBoardItems';
import { isPendingPlanningTestBar } from './usePlanningBoardTestBars';

import type { LaneSelection } from './gantt/planningBoardAlternateOrder';
import type { EnteredOrderAction, EnteredOrderPatch } from './gantt/planningBoardEnteredOrder';
import type { PlanningBoardTestBarControls } from './usePlanningBoardTestBars';
import type { usePlanningBoardWriteQueue } from './usePlanningBoardWriteQueue';
import type {
  GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardOverrideItemRequest, GrindingPlanningBoardOverridesRequest,
  GrindingPlanningBoardOverridesResponse, GrindingPlanningBoardTestBar
} from '@raspi-system/shared-types';

export function planningBoardEnteredOrderActions({ only, sourceRevision, disabled, tests, savedTests, currentItems, enqueue, save, seibanOrder, selection,
  canMoveResource, hasPendingSeiban, remember, notify }: {
  only: boolean;
  sourceRevision?: string;
  disabled: boolean;
  /** A save is running; only entered-order saves may queue behind another one. */
  tests: PlanningBoardTestBarControls;
  /** Latest saved test bars, so a queued save does not send the version read before the previous save. */
  savedTests: Map<string, GrindingPlanningBoardTestBar>;
  currentItems: () => GrindingPlanningBoardItem[];
  enqueue: ReturnType<typeof usePlanningBoardWriteQueue>['enqueue'];
  save: (request: GrindingPlanningBoardOverridesRequest) => Promise<GrindingPlanningBoardOverridesResponse>;
  seibanOrder: readonly string[];
  selection?: LaneSelection;
  canMoveResource: (item: GrindingPlanningBoardItem, resource: string) => boolean;
  hasPendingSeiban: ReturnType<typeof usePlanningBoardWriteQueue>['hasPendingSeiban'];
  remember: (previous: EnteredOrderPatch[]) => void;
  notify: (text: string, kind: 'error') => void;
}) {
  const newerTest = (bar: GrindingPlanningBoardTestBar) => {
    const saved = savedTests.get(bar.itemId);
    return saved && saved.version > bar.version ? saved : bar;
  };
  const enqueuePatches = (patches: readonly EnteredOrderPatch[], onSaved: (previous: EnteredOrderPatch[]) => void, label: string, movedIds?: string[]) => {
    if (!patches.length || disabled) return false;
    const byId = new Map([...currentItems(), ...tests.bars].map(item => [item.itemId, item]));
    const byPatch = new Map(patches.map(patch => [patch.itemId, patch]));
    const members = patches.flatMap(patch => byId.has(patch.itemId) ? [byId.get(patch.itemId)!] : []);
    const invalid = members.some(item => {
      if (item.isCompleted) return true;
      if (item.kind === 'test') return Boolean(item.deletedAt || item.itemId.startsWith('test:pending:'));
      const resource = byPatch.get(item.itemId)?.resourceCd;
      return item.standardHoursMissing || hasPendingSeiban(item.fseiban, true) ||
        (resource !== undefined && !canMoveResource(item, resource ?? item.originalResourceCd ?? ''));
    });
    if (patches.length > GRINDING_PLANNING_BOARD_OVERRIDE_ITEM_LIMIT || members.length !== patches.length || invalid) {
      notify('対象の片を更新できません。表示を確認してください。', 'error');
      return false;
    }
    const previous = members.map((item): EnteredOrderPatch => {
      const patch = byPatch.get(item.itemId)!;
      return { itemId: item.itemId, alternateRank: item.alternateRank,
        ...(item.kind !== 'test' && patch.entered !== undefined ? { entered: item.entered ?? false } : {}),
        ...(patch.resourceCd !== undefined ? { resourceCd: item.kind === 'test' ? item.resourceCd : item.effectiveResourceCd } : {}) };
    });
    const testRanks = new Map(members.flatMap(item => {
      const rank = byPatch.get(item.itemId)?.alternateRank;
      const resourceCd = byPatch.get(item.itemId)?.resourceCd;
      return item.kind === 'test' && rank != null ? [[item.itemId, { alternateRank: rank, ...(resourceCd ? { resourceCd } : {}) }] as const] : [];
    }));
    const laneResources = (member: GrindingPlanningBoardBar) => {
      const source = resolveGrindingPlanningBoardResource(member, 'alternate');
      const target = byPatch.get(member.itemId)?.resourceCd;
      return target === undefined ? [source] : [source, target ?? (member.kind === 'test' ? source : member.originalResourceCd)];
    };
    let clearPreview: (() => void) | undefined;
    const queued = enqueue({
      localRequest: { operationType: 'overrides', payload: { entryOrder: true, movedIds, sourceRevision: sourceRevision ?? '',
        items: members.map(item => ({ ...byPatch.get(item.itemId)!, itemRevision: item.itemRevision, overrideVersion: item.version,
          expectedMountedResourceCd: item.kind === 'test' ? null : item.mountedResourceCd ?? null })) } },
      label, itemIds: [...byPatch.keys()], seibans: [...new Set(members.flatMap(item => item.kind === 'test' ? [] : [item.fseiban]))],
      order: true, quiet: true, laneResources: members.flatMap(laneResources), affectsLoad: patches.some(patch => patch.resourceCd !== undefined),
      apply: display => ({ ...display, items: display.items.map(item => {
        const patch = byPatch.get(item.itemId);
        return patch ? applyOptimisticOverride(item, { ...patch, itemRevision: item.itemRevision }) : item;
      }) }),
      save: ({ item, sourceRevision, laneGuard }) => save({
        entryOrder: true, movedIds, sourceRevision,
        ...laneGuard('cutting', members.flatMap(original => laneResources(original.kind === 'test' ? newerTest(original) : item(original)))),
        items: members.map(original => {
          const current = original.kind === 'test' ? newerTest(original) : item(original);
          const patch = original.kind === 'test' ? byPatch.get(current.itemId)! : withExpectedMount(byPatch.get(current.itemId)!, original);
          return { ...patch, itemRevision: current.itemRevision, overrideVersion: current.version } satisfies GrindingPlanningBoardOverrideItemRequest;
        })
      }),
      onSaved: result => { for (const bar of result.testBars ?? []) savedTests.set(bar.itemId, bar); clearPreview?.(); tests.accept(result); onSaved(previous); },
      onFailed: () => clearPreview?.(), onDiscarded: () => clearPreview?.()
    });
    if (queued && testRanks.size) clearPreview = tests.previewRanks?.(testRanks);
    return queued;
  };
  return {
    commit: (action: EnteredOrderAction, reveal?: (ids: string[]) => void) => {
      if (disabled && only) return true;
      const items = currentItems().filter(item => !item.standardHoursMissing && !item.isCompleted);
      const testBars = tests.bars.filter(bar => !bar.isCompleted && !bar.deletedAt);
      const bars = [...items, ...testBars];
      if (!only && action.kind === 'drop') {
        // An ordinary drop is left to the drag action. Finding that out only takes the drop target's lane.
        const { resource } = action.drop;
        const lane = planningBoardLaneOrder({ ...selection, seibanOrder, allocation: 'alternate',
          items: items.filter(item => (resolveGrindingPlanningBoardResource(item, 'alternate') ?? '未設定') === resource),
          testBars: testBars.filter(bar => bar.resourceCd === resource) });
        if (planEnteredOrder(bars, lane, action, only) === null) return false;
      }
      const order = planningBoardLaneOrder({ ...selection, items, testBars, seibanOrder, allocation: 'alternate' });
      const patches = planEnteredOrder(bars, order, action, only);
      if (patches === null) return false;
      const selected = new Set(action.ids);
      const copies = only && action.kind === 'again'
        ? testBars.filter(bar => selected.has(bar.itemId) && !isPendingPlanningTestBar(bar)) : [];
      if (copies.length && tests.disabled) return true;
      /** The last bar each patch adds to the entered part of its lane. */
      const addedTails = () => {
        const byId = new Map(items.map(item => [item.itemId, item]));
        const tails = new Map<string | null, GrindingPlanningBoardBar>();
        for (const patch of patches) {
          const item = byId.get(patch.itemId);
          if (patch.entered && item) tails.set(patch.resourceCd ?? resolveGrindingPlanningBoardResource(item, 'alternate'), item);
        }
        return tails;
      };
      const queued = enqueuePatches(patches, previous => {
        remember(previous);
        if (!reveal) return;
        if (action.kind === 'drop' && action.drop.targetId === null) reveal(action.ids.slice(-1));
        if (action.kind === 'again') reveal([...addedTails().values()].map(item => item.itemId));
      }, '入れた分', action.kind === 'again' ? patches.filter(p => p.entered).map(p => p.itemId)
        : action.kind === 'drop' ? [...action.ids] : undefined);
      if (copies.length && (!patches.length || queued)) {
        const byId = new Map<string, GrindingPlanningBoardBar>([...items, ...testBars].map(item => [item.itemId, item]));
        const tails = new Map<string | null, GrindingPlanningBoardBar>();
        for (const [resource, lane] of Object.entries(order)) {
          const tail = lane.map(id => byId.get(id)!).filter(isEnteredPlanningBoardBar).at(-1);
          if (tail) tails.set(resource, tail);
        }
        for (const [resource, item] of addedTails()) tails.set(resource, item);
        tests.copyAfter?.(copies.map(source => ({ source, after: tails.get(source.resourceCd) ?? source })));
      }
      return true;
    },
    undo: (patches: readonly EnteredOrderPatch[], onSaved: () => void) => enqueuePatches(patches, onSaved, '順番を戻す')
  };
}
