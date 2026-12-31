import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { DScheduleMinutesContext } from '../../productionSchedule/DScheduleMinutesContext';
import { normalizeMachineName } from '../../productionSchedule/machineName';

import { ganttResourceLabel } from './ganttResourceLabel';
import { isNormalGanttBar, planningBoardVisibleBars, type GanttBar, type GanttLayout } from './planningBoardGanttLayout';
import { placedForwardBar, type LayoutReads } from './planningBoardGanttReads';
import { sameGanttValue } from './planningBoardGanttSharing';
import { planningBoardSendOutRows } from './planningBoardLateStars';
import { PlanningBoardSendOutButton, type SendOutPopupPosition } from './PlanningBoardSendOutPopup';

export function sendOutBars(reads: LayoutReads, minutes: Parameters<typeof planningBoardSendOutRows>[1], stars?: Map<string, GanttBar[]>) {
  const lanes = new Map<string, GanttBar[]>();
  const dated = new Set<string>();
  for (const [key, row] of minutes) if (row.surfaceSendOutDates.length) dated.add(key.trim());
  for (const key of dated) for (const bar of reads.seiban(key).bars) {
    if (stars && isNormalGanttBar(bar) && minutes.get(bar.item.fseiban)?.surfaceSendOutDates.length) {
      if (!stars.has(bar.resource)) stars.set(bar.resource, []);
      stars.get(bar.resource)!.push(bar);
    }
    if (!placedForwardBar(bar)) continue;
    if (!lanes.has(bar.resource)) lanes.set(bar.resource, []);
    lanes.get(bar.resource)!.push(bar);
  }
  if (stars) for (const bars of stars.values()) bars.sort(reads.compare);
  // The rows are sorted by start later, so the lane order matters only for bars that start together.
  for (const bars of lanes.values()) bars.sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity) || reads.compare(a, b));
  return lanes;
}

/** Per-machine send-out rows, the open popup, and the brief highlight of a bar picked from it. */
export function usePlanningBoardSendOut(layout: GanttLayout, resourceNameMap: Readonly<Record<string, readonly string[]>>, reads?: LayoutReads) {
  const { rows: minutesRows } = useContext(DScheduleMinutesContext);
  const previousStars = useRef(new Map<string, GanttBar[]>());
  const { dated, stars } = useMemo(() => {
    const stars = new Map<string, GanttBar[]>();
    const dated = reads && sendOutBars(reads, minutesRows, stars);
    for (const [key, bars] of stars) {
      const before = previousStars.current.get(key);
      if (before && sameGanttValue(before, bars, true)) stars.set(key, before);
    }
    return { dated, stars };
  }, [reads, minutesRows]);
  useLayoutEffect(() => { previousStars.current = stars; }, [stars]);
  const byResource = useMemo(() => {
    const visible = reads ? undefined : new Set(planningBoardVisibleBars(layout));
    return new Map(layout.groups.flatMap((group) => group.resource === null ? [] : [
      [group.resource, { label: ganttResourceLabel(normalizeMachineName(group.label), resourceNameMap[group.resource]),
        rows: planningBoardSendOutRows(dated ? dated.get(group.resource) ?? []
          : group.rows.flatMap((row) => row.bars).filter((bar) => visible!.has(bar)), minutesRows) }] as const
    ]));
  }, [layout, minutesRows, resourceNameMap, reads, dated]);
  const position = useRef<SendOutPopupPosition | undefined>(undefined);
  const [opened, setOpened] = useState<{ resource: string; trigger: HTMLButtonElement } | null>(null);
  const toggle = useCallback((resource: string, trigger: HTMLButtonElement) => {
    setOpened((current) => current?.resource === resource ? null : { resource, trigger });
  }, []);
  const close = useCallback(() => {
    opened?.trigger.focus({ preventScroll: true });
    setOpened(null);
  }, [opened]);
  const resource = opened?.resource;
  const active = resource ? byResource.get(resource) : undefined;
  useEffect(() => { if (resource && !active?.rows.length) setOpened(null); }, [resource, active]);
  const [focusId, setFocusId] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const flash = useCallback((itemId: string) => {
    clearTimeout(timer.current);
    setFocusId(itemId);
    timer.current = setTimeout(() => setFocusId(null), 1200);
  }, []);
  const button = useCallback((target: string) => {
    const entry = byResource.get(target);
    return entry?.rows.length ? <PlanningBoardSendOutButton label={entry.label} count={entry.rows.length}
      open={target === resource} onToggle={(event) => toggle(target, event.currentTarget)} /> : null;
  }, [byResource, resource, toggle]);
  return { byResource, stars, position, resource, active, toggle, close, focusId, flash, button };
}

type LabelEntry = { text: string; count: number; open: boolean; node: ReactNode };

/** Machine labels with their send-out count, reusing each label node until its text, count or open state changes. */
export function usePlanningBoardSendOutLabels(groups: GanttLayout['groups'], sendOut: ReturnType<typeof usePlanningBoardSendOut>,
  render: (resource: string, label: string, count: number, open: boolean) => ReactNode) {
  const previous = useRef<{ render: typeof render; labels: Map<string, LabelEntry> } | null>(null);
  const { byResource, resource: openResource } = sendOut;
  const labels = useMemo(() => new Map(groups.filter((group) => group.resource).map((group) => {
    const old = previous.current?.render === render ? previous.current.labels.get(group.resource!) : undefined;
    const entry = byResource.get(group.resource!)!;
    const count = entry.rows.length;
    const open = openResource === group.resource;
    return [group.resource!, old?.text === entry.label && old.count === count && old.open === open ? old :
      { text: entry.label, count, open, node: render(group.resource!, entry.label, count, open) }];
  })), [groups, render, byResource, openResource]);
  useLayoutEffect(() => { previous.current = { render, labels }; }, [render, labels]);
  return labels;
}
