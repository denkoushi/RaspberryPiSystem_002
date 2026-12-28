import clsx from 'clsx';
import { Fragment, useContext, useEffect, useState } from 'react';

import { SelfInspectionNonconformityPanel } from '../../../work-instructions/SelfInspectionNonconformityPanel';
import { normalizeMachineName } from '../../productionSchedule/machineName';
import { usePlanningBoardOffline } from '../offline/planningBoardOfflineContext';
import { isPlanningBoardWriteBlocked } from '../offline/planningBoardWriteGate';
import { pageZoom } from '../pageZoom';
import { PlanningBoardCompletionBlockedContext } from '../planningBoardCompletionBlocked';
import { PlanningBoardCompletionButton } from '../PlanningBoardCompletionButton';
import { PlanningBoardNonconformitiesContext, planningBoardNonconformities } from '../planningBoardNonconformities';
import { PlanningBoardPiecePopover } from '../PlanningBoardPiecePopover';

import { ganttResourceLabel } from './ganttResourceLabel';
import { type ChainStripBar, planningBoardPieceQuantity, planningBoardProcessGroupKey } from './planningBoardChainStripBars';
import { PlanningBoardPalletKeypad } from './PlanningBoardPalletKeypad';
import { ganttBarBackground } from './planningBoardSeibanColor';

import type { PlanningBoardMount } from './planningBoardGanttViewTypes';
import type { PlanningBoardChainView } from './usePersistedPlanningBoardChainView';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import type { CSSProperties, Ref } from 'react';

type Props = {
  ref?: Ref<HTMLDivElement>;
  bottom: number;
  selectedItemIds: ReadonlySet<string>;
  onCompleteToggle?: (item: GrindingPlanningBoardItem, intent: 'complete' | 'incomplete') => void;
  mount?: PlanningBoardMount;
  /** Steps of items that cannot carry a mark get no 「段」 button. */
  canMount?: (item: GrindingPlanningBoardItem) => boolean;
  completionPendingItemIds?: ReadonlySet<string>;
  disabled?: boolean;
  pieceDisabled?: boolean;
  bars: ChainStripBar[];
  seibanColors?: ReadonlyMap<string, string>;
  pieceRanges?: ReadonlyMap<string, string>;
  resourceNameMap: Record<string, string[]>;
  currentItemId: string | null;
  nonconformityResourceCd?: string;
  onStep: (bar: ChainStripBar) => void;
  onClose: () => void;
  chainView?: PlanningBoardChainView;
  onChainViewToggle?: () => void;
  palletRequest?: { itemId: string; seq: number } | null;
};
function nonconformityPanelStyle(button: HTMLButtonElement, count: number): CSSProperties {
  const zoom = pageZoom();
  const strip = button.closest('[role=region]')!.getBoundingClientRect();
  const bar = [...document.querySelectorAll('[data-testid^=planning-gantt-bar-][aria-pressed=true]')].map((element) => element.getBoundingClientRect()).find((rect) => rect.right > 0 && rect.left < innerWidth);
  return { width: `min(calc(${100 / zoom}vw - 16px), ${count > 1 ? 96 : 48}rem)`, maxWidth: 'none',
    ...(strip.top < innerHeight / 2 ? { top: strip.bottom / zoom + 8, maxHeight: (innerHeight - strip.bottom) / zoom - 16 } : { bottom: (innerHeight - strip.top) / zoom + 8, maxHeight: strip.top / zoom - 16 }),
    ...(bar && bar.left < 600 ? { right: 8 } : { left: 8 }) };
}

export function PlanningBoardChainStrip({ ref, bottom, selectedItemIds, seibanColors, bars, pieceRanges, resourceNameMap, currentItemId, nonconformityResourceCd = bars[0]!.resource, onStep, onClose, chainView, onChainViewToggle, onCompleteToggle, mount, canMount, completionPendingItemIds, disabled, pieceDisabled, palletRequest }: Props) {
  const part = bars[0]!.item;
  const [palletFor, setPalletFor] = useState<string | null>(null);
  const [undoFor, setUndoFor] = useState<string | null>(null);
  useEffect(() => { setPalletFor(null); setUndoFor(null); }, [part.itemId, currentItemId]);
  useEffect(() => { if (palletRequest) setPalletFor(palletRequest.itemId); }, [palletRequest]);
  const palletBar = mount && palletFor ? bars.find((bar) => bar.item.itemId === palletFor && !bar.item.isCompleted && bar.item.mountedResourceCd === bar.resource) : undefined;
  const palletPending = palletFor !== null && Boolean(completionPendingItemIds?.has(palletFor));
  // A failed or refused mount leaves no mounted bar; forget it so a later mount from another kiosk does not open the pad.
  useEffect(() => { if (palletFor && !palletBar && !palletPending) setPalletFor(null); }, [palletFor, palletBar, palletPending]);
  const { gate, frozen: offline } = usePlanningBoardOffline();
  const frozen = isPlanningBoardWriteBlocked(offline, gate);
  const nonconformities = useContext(PlanningBoardNonconformitiesContext);
  const completionBlockedItemIds = useContext(PlanningBoardCompletionBlockedContext);
  const processes = new Map<string, ChainStripBar[]>();
  for (const bar of bars) {
    const key = planningBoardProcessGroupKey(bar.item);
    const group = processes.get(key);
    if (group) group.push(bar);
    else processes.set(key, [bar]);
  }
  return <div ref={ref} style={{ bottom }} data-testid="planning-gantt-chain-strip" role="region" aria-label="工程のつながり" className="absolute inset-x-0 z-50 border-t border-white bg-slate-200 shadow-[0_-8px_16px_rgba(0,0,0,.55)]">
    {/* Keep the scroll clip above the raised piece without increasing the strip height. */}
    <div className="pointer-events-none -mt-[19px] overflow-x-auto pt-[18px]">
    <div className="pointer-events-auto flex h-10 w-max min-w-full items-center gap-2 whitespace-nowrap px-2 text-xs text-slate-900">
    <div className="flex shrink-0 items-baseline gap-2 whitespace-nowrap">
      <strong className="text-[15px]">{part.fhinmei || part.fhincd}</strong>
      <span className="text-[13px] text-slate-700">{part.fseiban} · {part.fhincd} · {processes.size}工程</span>
    </div>
    <span className="contents [&>div>button]:h-[30px] [&>div>button]:min-h-0"><SelfInspectionNonconformityPanel key={part.itemId} variant="strip" items={planningBoardNonconformities(nonconformities, part.fhincd, nonconformityResourceCd)} panelStyle={nonconformityPanelStyle} /></span>
    {[...processes.entries()].map(([key, group], index) => <Fragment key={key}>
      {index > 0 && <span aria-hidden="true" className="text-slate-600">→</span>}
      <span className="flex shrink-0 items-center gap-1.5 text-[13px] font-bold">
        <span className="grid h-[18px] w-[18px] place-items-center rounded-full bg-slate-700 font-mono text-[11px] text-white">{index + 1}</span>
        <span>工順{group[0]!.item.processOrder}</span>
      </span>
      {group.map((bar, pieceIndex) => {
        const { item, resource } = bar;
        const quantity = item.kind === 'piece' ? planningBoardPieceQuantity(item, pieceRanges) : undefined;
        const current = !item.isCompleted && currentItemId === item.itemId;
        const imported = item.completionSource === 'import';
        const pending = disabled || completionPendingItemIds?.has(item.itemId);
        const completionBlocked = disabled || completionBlockedItemIds.has(item.itemId);
        const machine = ganttResourceLabel(normalizeMachineName(resource), resourceNameMap[resource]);
        const press = item.isCompleted
          ? onCompleteToggle && !imported && !completionBlocked ? () => setUndoFor(undoFor === item.itemId ? null : item.itemId) : undefined
          : () => { setUndoFor(null); onStep(bar); };
        const machineClass = clsx('text-[13px]', item.isCompleted ? 'text-slate-400' : current ? 'font-bold text-slate-900' : 'font-bold text-slate-700');
        const stepLabel = `工順${item.processOrder} ${quantity ? `${quantity} ` : ''}${machine}`;
        return <div key={item.itemId} className={clsx('relative flex h-[34px] shrink-0 items-center',
          pieceIndex > 0 && 'ml-1 before:absolute before:-left-[7px] before:inset-y-1.5 before:w-px before:bg-slate-400')}>
          <div className={clsx('flex shrink-0 items-center gap-1.5',
            press && 'cursor-pointer',
            current ? 'z-[2] h-[42px] -translate-y-[14px] rounded-md px-2.5 shadow-[0_12px_0_-4px_rgba(15,23,42,.35),0_16px_22px_rgba(0,0,0,.6)]' : 'h-full rounded px-1.5',
            item.isCompleted && 'text-slate-500')}
            style={current ? { background: ganttBarBackground(seibanColors?.get(item.fseiban), bar.tone === 'late', bar.opSplitIndex) } : undefined}
            onClick={press ? (event) => { if (event.target instanceof Element && event.currentTarget.contains(event.target) && !event.target.closest('button')) press(); } : undefined}>
            {!item.isCompleted && <span className="contents text-sm font-bold tabular-nums [&>span>button]:h-[30px] [&>span>button]:min-h-0 [&>span>button]:min-w-0 [&>span>button]:px-1.5 [&>span>button]:text-sm [&>span>button]:font-bold [&>span>button]:text-slate-100">
              <PlanningBoardPiecePopover item={item} variant="gantt" stripQuantity={quantity} selected={selectedItemIds.has(item.itemId)} disabled={pieceDisabled || pending} />
            </span>}
            {press ? <button type="button" aria-label={stepLabel} aria-current={current ? 'step' : undefined}
              className={clsx('flex h-full items-center gap-1.5 text-left', machineClass)} onClick={press}>
              {item.isCompleted && quantity && <span className="text-sm font-bold tabular-nums">{quantity}</span>}{machine}
            </button> : <span className={clsx('flex items-center gap-1.5', machineClass)}>
              {quantity && <span className="text-sm font-bold tabular-nums">{quantity}</span>}{machine}
            </span>}
            {item.isCompleted ? (undoFor === item.itemId && onCompleteToggle && !imported
              ? <button type="button" data-planning-board-piece-write="completion" disabled={completionBlocked} aria-disabled={frozen || undefined}
                className="h-7 shrink-0 rounded border-2 border-[#b91c1c] bg-white px-2 font-bold text-[#b91c1c]"
                onClick={() => { setUndoFor(null); onCompleteToggle(item, 'incomplete'); }}>戻す</button>
              : <span className="text-sm" title={imported ? '取込で完了' : undefined}>{imported ? '取込' : '✓'}</span>)
              : onCompleteToggle && <PlanningBoardCompletionButton item={item} onToggle={onCompleteToggle} tone="light" disabled={disabled} />}
            {mount && !item.isCompleted && (!canMount || canMount(item)) && <button type="button" aria-label="取り付け"
              aria-pressed={item.mountedResourceCd === resource} aria-disabled={frozen || undefined}
              disabled={pending || mount.disabled || resource !== item.effectiveResourceCd}
              className="grid h-[30px] min-w-[30px] shrink-0 place-items-center rounded-sm border-2 border-slate-700 bg-white px-1 font-bold tabular-nums text-slate-900 aria-pressed:bg-slate-900 aria-pressed:text-white disabled:opacity-60"
              onClick={() => {
                mount.toggle(item, resource);
                setPalletFor(item.mountedResourceCd === resource ? null : item.itemId);
              }}>{item.mountedResourceCd === resource && item.mountedPalletNo != null ? item.mountedPalletNo : '段'}</button>}
          </div>
        </div>;
      })}
    </Fragment>)}
    <div className="ml-auto flex shrink-0 gap-2">
      {onChainViewToggle && <button type="button" aria-label={`線の表示を切り替える(今は${chainView === 'pieces' ? '分割' : '工順'})`} className="h-[30px] rounded border border-slate-500 bg-white px-2.5 text-[13px]" onClick={onChainViewToggle}>{chainView === 'pieces' ? '分割' : '工順'}</button>}
      <button type="button" aria-label="工程のつながりを閉じる" className="h-[30px] rounded border border-slate-500 bg-white px-2.5 text-[13px]" onClick={onClose}>× 閉じる</button>
    </div>
    </div>
    </div>
    {mount && palletBar && <PlanningBoardPalletKeypad key={palletBar.item.itemId} disabled={disabled || mount.disabled || completionPendingItemIds?.has(palletBar.item.itemId)}
      onSubmit={(palletNo) => { mount.setPallet(palletBar.item, palletBar.resource, palletNo); setPalletFor(null); }} onClose={() => setPalletFor(null)} />}
  </div>;
}
