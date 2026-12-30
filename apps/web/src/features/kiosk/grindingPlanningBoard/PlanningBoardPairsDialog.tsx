import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { useId, useState } from 'react';

import {
  createKioskGrindingPlanningBoardPair, deleteKioskGrindingPlanningBoardPair,
  getKioskGrindingPlanningBoardPairCandidates, getKioskGrindingPlanningBoardPairs,
  getKioskGrindingPlanningBoardPairStatus, getKioskGrindingPlanningBoardPairSuggestions,
  type PlanningBoardPlant, type GrindingPlanningBoardPairPart
} from '../../../api/domains/production-schedule/grinding-planning-board';
import { productionScheduleQueryKeys } from '../../../api/queryKeys/productionSchedule';
import { Dialog } from '../../../components/ui/Dialog';

import { LockedButtonMark } from './gantt/PlanningBoardWaiting';
import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { projectPairs } from './offline/planningBoardOutboxTestBars';
import { PlanningBoardPartSearchKeyboard, usePlanningBoardPartSearch } from './PlanningBoardPartSearchKeyboard';

function partLabel(part: GrindingPlanningBoardPairPart) {
  return `${part.partName} ${part.partCode}`;
}

export function PlanningBoardPairsDialog({ localBase, plant = 'mishima', onClose }: { localBase?: import('./offline/planningBoardOutbox').Confirmed; plant?: PlanningBoardPlant; onClose: () => void }) {
  const [first, setFirst] = useState<GrindingPlanningBoardPairPart | null>(null);
  const [secondChoice, setSecondChoice] = useState<GrindingPlanningBoardPairPart | null>();
  const [pending, setPending] = useState(false);
  // 保存中の印を出すボタン。行の品名と品番か 'create'。組の ID は2つの行で同じなので使わない。
  const [pressed, setPressed] = useState('');
  const [failed, setFailed] = useState(false);
  const { frozen, gate, enabled, refreshRead, localOperationEnabled, outbox } = usePlanningBoardOffline();
  const client = useQueryClient();
  const instance = useId();
  const site = localBase?.siteKey;
  const pairsKey = ['kiosk-grinding-planning-board-pairs', plant, localOperationEnabled ? [site, localBase?.devicePartition] : instance] as const;
  const locked = frozen && !localOperationEnabled;
  const pendingPairs = outbox?.operations.filter(op => op.siteKey === site && op.operationType.startsWith('pair/')) ?? [];
  const registered = useQuery({ queryKey: pairsKey, enabled: !frozen && !pendingPairs.length, queryFn: async () => {
    const data = await getKioskGrindingPlanningBoardPairs();
    if (localOperationEnabled && site) await outbox?.savePairs?.(site, data.pairs);
    return data;
  } });
  const candidates = useQuery({ queryKey: [...pairsKey, 'candidates'], enabled: !frozen, queryFn: async () => {
    const data = await getKioskGrindingPlanningBoardPairCandidates(plant);
    if (localOperationEnabled && site) await outbox?.savePairParts?.(site, plant, data.parts);
    return data;
  } });
  const status = useQuery({ queryKey: [...pairsKey, 'status'], queryFn: () => getKioskGrindingPlanningBoardPairStatus(plant), enabled: !frozen });
  const cached = useQuery({ queryKey: [...pairsKey, 'cached-candidates'], networkMode: 'always',
    enabled: !!(localOperationEnabled && site && outbox?.readPairParts && !candidates.data),
    queryFn: () => outbox!.readPairParts!(site!, plant) });
  const parts = candidates.data?.parts ?? cached.data;
  const search = usePlanningBoardPartSearch(parts);
  const base = localOperationEnabled && site ? outbox?.pairs?.[site] ?? registered.data?.pairs : registered.data?.pairs;
  const pairs = projectPairs(base ?? [], pendingPairs);
  const partnerByCode = new Map(pairs.flatMap((pair) => [
    [pair.firstPartCode, { id: pair.id, partCode: pair.secondPartCode, partName: pair.secondPartName }] as const,
    [pair.secondPartCode, { id: pair.id, partCode: pair.firstPartCode, partName: pair.firstPartName }] as const
  ]));
  const firstCode = first?.partCode ?? '';
  const registeredPartner = partnerByCode.get(firstCode);
  const suggestions = useQuery({
    queryKey: [...pairsKey, 'suggestions', firstCode], queryFn: () => getKioskGrindingPlanningBoardPairSuggestions(firstCode, plant),
    enabled: Boolean(firstCode) && !registeredPartner && !frozen
  });
  const availableSuggestions = suggestions.data?.suggestions.filter(({ partCode }) => !partnerByCode.has(partCode)) ?? [];
  const second = registeredPartner ?? (secondChoice === undefined ? availableSuggestions[0] ?? null : secondChoice);
  const options = availableSuggestions.length ? availableSuggestions : search.hits;
  // Pairs are shared by both plants, so list only this plant's parts. An empty Mishima list keeps every pair removable.
  const candidateCodes = parts && (plant === 'sendai' || parts.length)
    ? new Set(parts.map(({ partCode }) => partCode)) : null;
  const listedCodes = new Set(status.data?.parts.map(({ partCode }) => partCode));
  const statusParts = [...(status.data?.parts ?? []), ...pairs.flatMap((pair) => [
    { partCode: pair.firstPartCode, partName: pair.firstPartName, seibanCount: 0 },
    { partCode: pair.secondPartCode, partName: pair.secondPartName, seibanCount: 0 }
  ]).filter(({ partCode }) => (!candidateCodes || candidateCodes.has(partCode)) && !listedCodes.has(partCode))];
  const pairedCount = statusParts.filter(({ partCode }) => partnerByCode.has(partCode)).length;
  const disabled = pending || locked || !base;
  const canSave = first && second && !disabled && !suggestions.isLoading && !registeredPartner && !partnerByCode.has(second.partCode);
  const pickFirst = (part: GrindingPlanningBoardPairPart | null) => {
    setFirst(part);
    setSecondChoice(undefined);
  };
  const isSelected = (partCode: string) => partCode === firstCode || partCode === second?.partCode;

  const save = async (operation: () => Promise<unknown>, afterSave: () => void, deleteId?: string) => {
    setPending(true);
    setFailed(false);
    try {
      if (localOperationEnabled) {
        if (!outbox || !localBase || !gate.attemptLocal()) throw new Error();
        const pair = deleteId ? pairs.find(p => p.id === deleteId) : first && second && {
          id: 'local-' + crypto.randomUUID(), firstPartCode: first.partCode, firstPartName: first.partName,
          secondPartCode: second.partCode, secondPartName: second.partName };
        if (!pair) throw new Error();
        const codes = [pair.firstPartCode, pair.secondPartCode];
        const expectedMemberships = codes.map(partCode => ({ partCode, pairId: partnerByCode.get(partCode)?.id ?? null,
          partner: partnerByCode.get(partCode)?.partCode ?? null }));
        const common = { ...localBase, targetIds: codes.map(code => 'pair:' + code) };
        await outbox.enqueue(deleteId ? { ...common, operationType: 'pair/delete', payload: { id: deleteId, expectedMemberships } }
          : { ...common, operationType: 'pair/create', payload: { ...pair, expectedMemberships } });
        afterSave();
        return;
      }
      await gate.run(operation);
      afterSave();
      if (enabled) void refreshRead('board').catch(() => undefined);
      else void client.invalidateQueries({ queryKey: productionScheduleQueryKeys.grindingPlanningBoardAll });
    } catch {
      setFailed(true);
    } finally {
      if (!localOperationEnabled) await client.invalidateQueries({ queryKey: pairsKey, exact: true });
      setPending(false);
    }
  };

  return <Dialog isOpen ariaLabel="組" onClose={pending ? () => undefined : onClose} size="full"
    overlayZIndex={90} overlayClassName="!items-center"
    className="!my-0 !max-w-[1760px] overflow-y-auto !rounded-[14px] !border !border-slate-600 !bg-slate-950 !px-6 !pb-6 !pt-5 !text-slate-100">
    <div className="flex items-center justify-between gap-3">
      <h2 className="text-[22px] font-bold">組</h2>
      <button type="button" aria-label="閉じる" onClick={onClose} disabled={pending}
        className="h-11 w-11 rounded-lg border border-slate-600 text-xl">✕</button>
    </div>
    <div className="mt-3.5 grid gap-3.5 min-[1100px]:grid-cols-[min(520px,29.5%)_minmax(0,1fr)_minmax(0,1fr)]">
      <PlanningBoardPartSearchKeyboard search={search} disabled={pending || locked || candidates.isLoading} largeButtons />
      <div className="flex min-w-0 flex-col overflow-hidden rounded-[10px] border border-slate-600"
        aria-busy={candidates.isLoading || suggestions.isLoading}>
        <div className="bg-slate-800 px-3 py-2 text-right text-sm tabular-nums text-slate-400">
          {first && availableSuggestions.length ? `${partLabel(first)} ⇄` : `${options.length}件`}
        </div>
        <div role="group" aria-label="品番候補" className="h-[clamp(250px,calc(100dvh-200px),690px)] overflow-y-auto">
          {options.map((part) => {
            const { partCode, partName } = part;
            const partner = partnerByCode.get(partCode);
            const selected = isSelected(partCode);
            return <button key={partLabel(part)} type="button" aria-pressed={selected}
              disabled={disabled || suggestions.isLoading}
              onClick={() => {
                if (!first || registeredPartner || partner) pickFirst(part);
                else if (partCode === firstCode) pickFirst(null);
                else setSecondChoice(partCode === second?.partCode ? null : part);
              }}
              className={clsx('flex min-h-12 w-full items-center justify-between gap-2 border-t border-slate-600 px-3 py-1.5 text-left',
                selected && 'bg-violet-400/20 font-bold text-violet-100', (partner || disabled) && 'opacity-60')}>
              <span className="flex min-w-0 flex-col gap-0.5 break-words">{partName}
                <span className="font-mono text-[13px] text-slate-400">{partCode}</span>
              </span>
              <span className="shrink-0 font-mono text-[13px] text-violet-300">
                {partner ? `⇄ ${partner.partCode}` : 'seibanCount' in part && `${part.seibanCount}製番`}
              </span>
            </button>;
          })}
        </div>
      </div>
      <div className="flex min-w-0 flex-col overflow-hidden rounded-[10px] border border-slate-600" aria-busy={status.isLoading || registered.isLoading}>
        <div className="bg-slate-800 px-3 py-2 text-right text-sm tabular-nums text-slate-400">組 {pairedCount} / {statusParts.length}</div>
        <div role="group" aria-label="組の有無" className="flex h-[clamp(250px,calc(100dvh-200px),690px)] flex-col gap-1.5 overflow-y-auto p-1.5">
          {statusParts.map((part) => {
            const partner = partnerByCode.get(part.partCode);
            const selected = isSelected(part.partCode);
            return <div key={partLabel(part)} className={clsx('flex min-h-[46px] shrink-0 items-center gap-2 rounded-[10px] border pl-3 pr-1.5',
              selected ? 'border-violet-300 bg-violet-400/15' : 'border-slate-700')}>
              <button type="button" aria-pressed={selected} disabled={disabled} onClick={() => pickFirst(part)}
                className="grid min-h-11 min-w-0 flex-1 grid-cols-[minmax(0,1.1fr)_auto_minmax(0,1.4fr)] items-center gap-2 text-left">
                <b className="truncate text-[15px]" title={part.partName}>{part.partName}</b>
                <span className="font-mono text-[13px] text-slate-400">{part.partCode}</span>
                {partner
                  ? <span className="min-w-0 break-words text-sm text-sky-300">⇄ {partner.partName} <span className="font-mono text-[13px]">{partner.partCode}</span></span>
                  : <span className="flex flex-wrap items-center justify-between gap-x-1 text-sm text-slate-500">未
                    <span className="font-mono text-xs">{part.seibanCount}製番</span>
                  </span>}
              </button>
              {partner && <span className="relative flex shrink-0">
                <button type="button" aria-label={`${partLabel(part)} ⇄ ${partLabel(partner)}を削除`} disabled={disabled}
                  className="h-11 w-11 shrink-0 rounded-lg border border-slate-600"
                  onClick={() => { setPressed(partLabel(part)); void save(() => deleteKioskGrindingPlanningBoardPair(partner.id), () => pickFirst(null), partner.id); }}>✕</button>
                <LockedButtonMark waiting={pending && pressed === partLabel(part)} />
              </span>}
            </div>;
          })}
        </div>
      </div>
    </div>
    <div className="mt-2.5 grid grid-cols-[minmax(0,1fr)_32px_minmax(0,1fr)_minmax(100px,160px)] items-center gap-2">
      {[first, second].map((part, index) => <button key={index} type="button" style={{ gridColumn: index ? 3 : 1, gridRow: 1 }}
        aria-label={part ? `${index + 1}つ目 ${partLabel(part)}` : `${index + 1}つ目`}
        disabled={pending || !part || (index === 1 && Boolean(registeredPartner))}
        onClick={() => index === 0 ? pickFirst(null) : setSecondChoice(null)}
        className={clsx('flex min-h-12 min-w-11 flex-col items-center justify-center gap-0.5 break-words rounded-[10px] border-2 px-2 text-base font-bold leading-tight',
          part ? 'border-violet-400 bg-violet-400/15 text-violet-100' : 'border-dashed border-slate-600',
          !part && (index === 0 || first) && '!border-violet-300')}>
        {part && <><span>{part.partName}</span><small className="font-mono text-[13px] font-semibold text-slate-400">{part.partCode}</small></>}
      </button>)}
      <span aria-hidden="true" className="col-start-2 row-start-1 text-center text-xl text-slate-400">⇄</span>
      <span className="relative col-start-4 row-start-1 grid">
        <button type="button" disabled={!canSave}
          className={clsx('h-12 rounded-[10px] text-base font-extrabold',
            registeredPartner ? 'border-2 border-sky-300 text-sky-300' : 'bg-violet-300 text-indigo-950 disabled:opacity-35')}
          onClick={() => {
            if (!canSave) return;
            setPressed('create');
            void save(() => createKioskGrindingPlanningBoardPair({
              firstPartCode: first.partCode, firstPartName: first.partName,
              secondPartCode: second.partCode, secondPartName: second.partName
            }), () => { pickFirst(null); search.setQuery(''); });
          }}>{registeredPartner ? '登録済み' : '組にする'}</button>
        <LockedButtonMark waiting={pending && pressed === 'create'} />
      </span>
    </div>
    {(failed || registered.isError || candidates.isError || status.isError) &&
      <p role="alert" className="mt-2 text-sm text-rose-300">{failed ? '組を更新できませんでした。' : '組を読み込めませんでした。'}</p>}
  </Dialog>;
}
