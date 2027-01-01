import { GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS, isEnteredPlanningBoardBar } from '@raspi-system/shared-types';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { useKioskGrindingPlanningBoardResourceMinutes, useUpdateKioskGrindingPlanningBoardResourceMinutesSource, useKioskGrindingPlanningBoardResourceCapacity, useUpdateKioskGrindingPlanningBoardResourceCapacity } from '../../../../api/hooks';
import { useFrozenValue, usePlanningBoardOffline, useRestoredOverride } from '../offline/planningBoardOfflineContext';
import { useOfflineResourceMinutes, useOfflineResourceCapacity, useOfflineSameModelGroups } from '../offline/planningBoardOfflineQueries';
import { projectCapacity } from '../offline/planningBoardOutbox';
import { projectMinutes } from '../offline/planningBoardOutboxPieces';
import { useSeibanGroups, useStableRows } from '../planningBoardSeibanGroups';
import { PLANNING_BOARD_TWO_MACHINE, planningBoardPair, planningBoardResourceMatches } from '../planningBoardTwoMachine';
import { resolveGrindingPlanningBoardResource } from '../sortGrindingPlanningBoardItems';
import { usePlanningBoardQueryData } from '../usePlanningBoardQueryData';

import { isPlanningBoardEscape } from './planningBoardEscape';
import { planningBoardLayoutState } from './planningBoardForwardChanges';
import { canUseLaneIndex, nextWorkingStart } from './planningBoardGanttLayout';
import { planningBoardIndexedLayout } from './planningBoardIndexedLayout';
import { placeMissingHoursMarks } from './planningBoardMissingHoursMarks';
import { useLatestCallback } from './useLatestCallback';
import { usePersistedPlanningBoardEnteredView } from './usePersistedPlanningBoardEnteredView';
import { usePersistedPlanningBoardGanttMode } from './usePersistedPlanningBoardGanttMode';
import { usePlanningBoardGanttScale } from './usePersistedPlanningBoardGanttScale';
import { usePersistedPlanningBoardSingleResource } from './usePersistedPlanningBoardSingleResource';

import type { PlanningBoardTestBarControls } from '../usePlanningBoardTestBars';
import type { GanttLayoutOptions } from './planningBoardGanttLayout';
import type { PlanningBoardGanttHandle } from './PlanningBoardGanttView';
import type { GrindingPlanningBoardResourceDailyHours, ProductionSchedulePlant } from '@raspi-system/shared-types';

const DEFAULT_CAPACITY: GanttLayoutOptions['dailyHoursByResource'] = {};
const EMPTY_ITEMS: GanttLayoutOptions['items'] = [];

export function usePlanningBoardGantt(options: Omit<GanttLayoutOptions, 'scale' | 'dailyHoursByResource' | 'runsThroughBreaks'> & {
  saveSettings?: (requests: Exclude<import('@raspi-system/shared-types').PlanningBoardSettingsRequest, { operationType: 'same-model-resource-groups' }>[]) => Promise<void>;
  enabled: boolean;
  machineSelectionLocked?: boolean;
  enteredOrderSupported?: boolean;
  plant?: ProductionSchedulePlant;
  preferenceScope: string;
}) {
  const { gate, enabled: offlineEnabled, refreshRead, restored } = usePlanningBoardOffline();
  const { enabled, machineSelectionLocked, preferenceScope, items, resources, seibanOrder, view, allocation, today, now, category, resourceCategories, processStates, laneOrder, alternatePartKeys, alternateRows, arrivalFilterEnabled } = options;
  const modeChoice = usePersistedPlanningBoardGanttMode();
  const [mode, changeMode] = useRestoredOverride(restored?.display.mode, modeChoice.mode, modeChoice.changeMode);
  const { scale: localScale, homeKey, changeScale: setScale } = usePlanningBoardGanttScale();
  const [scale, changeScale] = useRestoredOverride(restored?.display.scale, localScale, setScale);
  const offlineMinutes = useOfflineResourceMinutes(enabled);
  const onlineMinutes = useKioskGrindingPlanningBoardResourceMinutes(enabled && !offlineEnabled);
  const minutes = offlineEnabled ? offlineMinutes : onlineMinutes;
  const { outbox, localOperationEnabled } = usePlanningBoardOffline();
  const snapshot = usePlanningBoardQueryData(minutes.data);
  const saveMinutes = outbox?.saveMinutes;
  const lastSaved = useRef<typeof snapshot>(undefined);
  useEffect(() => {
    if (!localOperationEnabled || restored || !saveMinutes || !snapshot || 'savedMinutes' in snapshot || lastSaved.current === snapshot) return;
    lastSaved.current = snapshot;
    void saveMinutes(snapshot).catch(() => { if (lastSaved.current === snapshot) lastSaved.current = undefined; });
  }, [localOperationEnabled, snapshot, saveMinutes, restored]);
  const resourceMinutes = useMemo(() => {
    if (!localOperationEnabled || !outbox) return snapshot;
    const site = snapshot?.siteKey ?? outbox.site;
    const base = (site && outbox.resourceMinutes?.[site]) || snapshot;
    return base && projectMinutes(base, outbox.operations);
  }, [snapshot, localOperationEnabled, outbox]);
  // The layout reads only own-source setup minutes; editing a part's per-unit minutes must not rebuild every bar.
  const layoutMinutes = usePlanningBoardQueryData(useMemo(() => {
    if (!resourceMinutes) return undefined;
    const own = new Set(resourceMinutes.ownSourceResourceCds);
    // Saves move the edited row to the end; sort so the comparison ignores order.
    return { ownSourceResourceCds: [...own].sort(), values: resourceMinutes.values.filter(value => own.has(value.resourceCd))
      .map(({ resourceCd, fhincd, setupMinutes }) => ({ resourceCd, fhincd, setupMinutes, perUnitMinutes: 0 }))
      .sort((a, b) => a.resourceCd.localeCompare(b.resourceCd) || a.fhincd.localeCompare(b.fhincd)) };
  }, [resourceMinutes]));
  const sourceMutation = useUpdateKioskGrindingPlanningBoardResourceMinutesSource();
  const [valueSheetResource, setValueSheetResource] = useState<string | null>(null);
  const offlineCapacity = useOfflineResourceCapacity(enabled);
  const onlineCapacity = useKioskGrindingPlanningBoardResourceCapacity(enabled && !offlineEnabled);
  const capacity = offlineEnabled ? offlineCapacity : onlineCapacity;
  const groupRead = useOfflineSameModelGroups(enabled && localOperationEnabled);
  const site = outbox?.site;
  const saveCapacity = outbox?.saveCapacity;
  const saveGroups = outbox?.saveGroups;
  const capacityRead = usePlanningBoardQueryData(capacity.data);
  const groupsRead = usePlanningBoardQueryData(groupRead.data);
  const hasRestoredCapacity = Boolean(restored && site && outbox?.resourceCapacity?.[site]);
  const hasRestoredGroups = Boolean(restored && groupsRead && outbox?.sameModelResourceGroups?.[groupsRead.siteKey]);
  useEffect(() => {
    if (localOperationEnabled && !hasRestoredCapacity && site && capacityRead && saveCapacity) void saveCapacity(site, capacityRead).catch(() => undefined);
  }, [localOperationEnabled, hasRestoredCapacity, site, capacityRead, saveCapacity]);
  useEffect(() => {
    if (localOperationEnabled && groupsRead && saveGroups && !hasRestoredGroups) void saveGroups(groupsRead).catch(() => undefined);
  }, [localOperationEnabled, groupsRead, saveGroups, hasRestoredGroups]);
  // The projection is rebuilt whenever the outbox changes; equal values must not lay every bar out again.
  const capacityData = usePlanningBoardQueryData(useMemo(() => {
    if (!localOperationEnabled || !site || !outbox) return capacityRead;
    const base = outbox.resourceCapacity?.[site] ?? capacityRead;
    return base && projectCapacity(base, outbox.operations, site);
  }, [localOperationEnabled, site, outbox, capacityRead]));
  const capacitySettingsVersion = capacityData?.settingsVersion;
  const capacityMutation = useUpdateKioskGrindingPlanningBoardResourceCapacity({ invalidateOnSuccess: !offlineEnabled });
  const { isPending, isError, mutate, mutateAsync } = capacityMutation;
  const writeStatus = useFrozenValue({ capacityPending: isPending, capacityError: isError,
    minutesPending: sourceMutation.isPending || (!(localOperationEnabled && resourceMinutes) && (minutes.isPending || minutes.isError)), minutesError: sourceMutation.isError || minutes.isError });
  const dailyHoursByResource = capacityData?.dailyHoursByResource ?? DEFAULT_CAPACITY;
  const runsThroughBreaks = useMemo(() => new Set(capacityData?.runsThroughBreaksResources ?? []), [capacityData?.runsThroughBreaksResources]);
  const paneResources = useMemo(() => [...new Set([...resources,
    ...items.map((item) => resolveGrindingPlanningBoardResource(item, allocation) ?? '未設定')
  ])], [allocation, items, resources]);
  const resourceOrder = useStableRows(useMemo(() => {
    if (!enabled) return paneResources;
    // Use the normal resource panes' device-local order, including filtered resources.
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(`kiosk.planning-board.resource-panes:${preferenceScope}`) ?? '[]');
      if (Array.isArray(saved)) {
        const order = saved.filter((entry): entry is string => typeof entry === 'string');
        return [...new Set([...order.filter((resource) => paneResources.includes(resource)), ...paneResources])];
      }
    } catch { /* Storage is optional. */ }
    return paneResources;
  }, [enabled, preferenceScope, paneResources]));
  const { resourceCd: singleResourceCd, changeResource } = usePersistedPlanningBoardSingleResource(preferenceScope, paneResources, options.plant);
  const [singleResourcePickerAnchor, setSingleResourcePickerAnchor] = useState<HTMLElement | null>(null);
  const closeSingleResourcePicker = useLatestCallback(() => setSingleResourcePickerAnchor(null));
  const openSingleResourcePicker = useLatestCallback((anchor: HTMLElement) => setSingleResourcePickerAnchor((current) => current === anchor ? null : anchor));
  const changeSingleResource = useLatestCallback((resource: string | null) => {
    setValueSheetResource(null);
    changeResource(resource);
    setSingleResourcePickerAnchor(null);
    if (resource) changeMode('forward');
  });
  useEffect(() => {
    if (!enabled) setSingleResourcePickerAnchor(null);
    if (!enabled || !singleResourceCd) return;
    const escape = (event: KeyboardEvent) => {
      // Dialogs close on window; inspect the still-mounted overlay before leaving single mode.
      if (isPlanningBoardEscape(event)) {
        if (valueSheetResource && planningBoardResourceMatches(singleResourceCd, valueSheetResource, paneResources)) setValueSheetResource(null);
        else if (!machineSelectionLocked) changeSingleResource(null);
      }
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [enabled, singleResourceCd, changeSingleResource, valueSheetResource, paneResources, machineSelectionLocked]);
  const enteredPreference = usePersistedPlanningBoardEnteredView();
  const pair = useMemo(() => planningBoardPair(singleResourceCd, resourceOrder), [singleResourceCd, resourceOrder]);
  const enteredPair = pair !== null && [...pair].sort().join('+') === PLANNING_BOARD_TWO_MACHINE;
  const enteredView = category === 'cutting' && enteredPair && options.enteredOrderSupported ? enteredPreference : undefined;
  const only = enteredView?.only;
  const layoutItems = useMemo(() => only ? items.filter(item => !item.isCompleted && isEnteredPlanningBoardBar(item) &&
    pair!.includes(resolveGrindingPlanningBoardResource(item, allocation) ?? '')) : items, [only, items, pair, allocation]);
  const layoutTests = useMemo(() => only ? options.testBars?.filter(test => pair!.includes(test.resourceCd)) : options.testBars, [only, options.testBars, pair]);
  const effectiveMode = singleResourceCd ? 'forward' : mode;
  const effectiveView = singleResourceCd ? 'resource' : view;
  const inputs = useMemo<GanttLayoutOptions>(() => {
    // Cheap values first: a changed setting must not walk every item before it rebuilds.
    return {
      now, today, scale, mode: effectiveMode, view: effectiveView, allocation, category,
      arrivalFilterEnabled: only ? false : arrivalFilterEnabled,
      dailyHoursByResource, runsThroughBreaks, resources: resourceOrder, seibanOrder, resourceCategories, processStates,
      laneOrder, alternatePartKeys, alternateRows, resourceMinutes: layoutMinutes,
      testBars: enabled ? layoutTests : undefined, items: enabled ? layoutItems : EMPTY_ITEMS
    };
  }, [layoutTests, enabled, layoutItems, allocation, effectiveView, seibanOrder, resourceOrder, layoutMinutes, dailyHoursByResource, runsThroughBreaks, today, scale, effectiveMode, now, category, resourceCategories, processStates, laneOrder, alternatePartKeys, alternateRows, arrivalFilterEnabled, only]);
  const indexed = canUseLaneIndex(inputs);
  const groups = useSeibanGroups(indexed ? inputs.items : EMPTY_ITEMS);
  const previous = useRef<ReturnType<typeof planningBoardIndexedLayout> | ReturnType<typeof planningBoardLayoutState> | null>(null);
  const computed = useMemo(() => {
    const last = previous.current;
    return indexed ? planningBoardIndexedLayout(inputs, groups, last && 'snapshot' in last ? last : undefined)
      : planningBoardLayoutState(last && 'snapshot' in last ? null : last, inputs);
  }, [indexed, inputs, groups]);
  useLayoutEffect(() => { previous.current = computed; }, [computed]);
  const layout = useMemo(() => indexed ? computed.layout : placeMissingHoursMarks(computed.layout, (resource, time) =>
    nextWorkingStart(time, dailyHoursByResource[resource] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS, !runsThroughBreaks.has(resource))
  ), [indexed, computed.layout, dailyHoursByResource, runsThroughBreaks]);
  const [selectingTestBarPosition, setSelectingTestBarPosition] = useState(false);
  useEffect(() => { setSelectingTestBarPosition(false); }, [enabled, effectiveMode, effectiveView, singleResourceCd, allocation, preferenceScope]);
  const testBarInsertion = { active: selectingTestBarPosition, setActive: setSelectingTestBarPosition };
  // The page already passes this callback to the toolbar. Share its pressed state on the same prop.
  const openTestBarDialog = Object.assign(() => setSelectingTestBarPosition((active) => !active), { pressed: selectingTestBarPosition });
  const viewRef = useRef<PlanningBoardGanttHandle>(null);
  const scrollToNextOverlap = useLatestCallback(() => viewRef.current?.scrollToNextOverlap());
  const scrollToNextLate = useLatestCallback(() => viewRef.current?.scrollToNextLate());
  // 2台表示では上下段の機械を同じ値にそろえるため、資源CDを複数受け取って順に書く。
  const writeCapacity = useLatestCallback((resourceCds: string | readonly string[], change: { unitSplitEnabled?: boolean; dailyHours?: GrindingPlanningBoardResourceDailyHours; runsThroughBreaks?: boolean }) => {
    const targets = typeof resourceCds === 'string' ? [resourceCds] : [...new Set(resourceCds)];
    if (targets.length === 0) return;
    if (localOperationEnabled) {
      void options.saveSettings?.(targets.map(resourceCd => ({ operationType: 'resource-capacity',
        payload: { resourceCd, ...change, expectedSettingsVersion: capacitySettingsVersion! } })));
      return;
    }
    if (!gate.attempt() || isPending) return;
    if (!offlineEnabled && targets.length === 1) { mutate({ resourceCd: targets[0]!, ...change }); return; }
    const writeAll = async () => { for (const resourceCd of targets) await mutateAsync({ resourceCd, ...change }); };
    if (!offlineEnabled) { void writeAll().catch(() => undefined); return; }
    void gate.run(writeAll).finally(() =>
      Promise.all(['board', 'load', 'resource-capacity'].map(refreshRead))).catch(() => undefined);
  });
  // 2台表示では押していない側の値も渡し、上下段の行の区切りを決める2つの値をまとめてそろえる。
  const changeCapacity = useLatestCallback((resourceCds: string | readonly string[], dailyHours: GrindingPlanningBoardResourceDailyHours, runsThroughBreaks?: boolean) =>
    writeCapacity(resourceCds, runsThroughBreaks === undefined ? { dailyHours } : { dailyHours, runsThroughBreaks }));
  const changeBreaks = useLatestCallback((resourceCds: string | readonly string[], runsThroughBreaks: boolean, dailyHours?: GrindingPlanningBoardResourceDailyHours) =>
    writeCapacity(resourceCds, dailyHours === undefined ? { runsThroughBreaks } : { dailyHours, runsThroughBreaks }));
  const changeUnitSplit = useLatestCallback((resourceCd: string, unitSplitEnabled: boolean) =>
    writeCapacity(resourceCd, { unitSplitEnabled }));
  return { plant: options.plant ?? 'mishima', alternatePartKeys, alternateRows, enteredView, openTestBarDialog, testBarInsertion, testBarControls: undefined as PlanningBoardTestBarControls | undefined,
    mode: effectiveMode, changeMode: (next: 'forward' | 'backward') => { if (next === 'backward') changeSingleResource(null); changeMode(next); },
    resourceMinutesItems: items, resourceMinutes, minutesPending: writeStatus.minutesPending, minutesError: writeStatus.minutesError,
    changeMinutesSource: (sources: Parameters<typeof sourceMutation.mutate>[0][]) => {
      if (localOperationEnabled) {
        const expectedSettingsVersion = resourceMinutes?.settingsVersion;
        if (expectedSettingsVersion === undefined) return;
        void options.saveSettings?.(sources.map(source => ({ operationType: 'resource-minutes/source',
          payload: { ...source, expectedSettingsVersion } })));
        return;
      }
      if (sources.length === 0 || !gate.attempt()) return;
      if (!offlineEnabled) sources.forEach((source) => sourceMutation.mutate(source));
      else void gate.run(async () => {
        for (const source of sources) await sourceMutation.mutateAsync(source);
      }).then(() =>
        Promise.all(['board', 'load', 'resource-minutes'].map(refreshRead))).catch(() => undefined);
    }, valueSheetOpen: valueSheetResource !== null && singleResourceCd !== null && planningBoardResourceMatches(singleResourceCd, valueSheetResource, paneResources),
    valueSheetResource, toggleValueSheet: (resource = singleResourceCd) => setValueSheetResource((current) => current === resource ? null : resource),
    capacityLoaded: capacityData?.unitSplitEnabledByResource !== undefined, unitSplitEnabledByResource: capacityData?.unitSplitEnabledByResource, singleResourceCd, singleResourcePickerAnchor, openSingleResourcePicker, closeSingleResourcePicker, changeSingleResource, singleResourceLanes: resourceOrder, scrollToNextLate, scale, homeKey, changeScale, layout, viewRef, scrollToNextOverlap, dailyHoursByResource, runsThroughBreaks, changeBreaks, changeUnitSplit,
    capacityPending: writeStatus.capacityPending, capacityError: writeStatus.capacityError, changeCapacity };
}
