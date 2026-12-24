import { isAxiosError } from 'axios';
import { createContext, useContext, useState } from 'react';

import { useConfigureKioskSessakuPieceOps } from '../../../../api/hooks/production-schedule/grinding-planning-board-mutations';
import { DScheduleMinutesContext } from '../../productionSchedule/DScheduleMinutesContext';
import { usePlanningBoardOffline } from '../offline/planningBoardOfflineContext';
import { PlanningBoardOutboxPreconditionError } from '../offline/planningBoardOutbox';
import { PieceOperationBlockedError } from '../planningBoardPieceOps';
import { isPlanningBoardWriteConflict, planningBoardWriteErrorMessage } from '../planningBoardWriteConflict';
import { LocalPieceBase } from '../usePlanningBoardPieceActions';

import { PlanningBoardMinutesStepper } from './PlanningBoardResourceMinutesSheet';

import type { GrindingPlanningBoardItem, GrindingPlanningBoardResourceMinutesResponse, SessakuPieceOpsConfigureRequest, SessakuPieceOpsClearRequest, SessakuPiecesMutationResponse } from '@raspi-system/shared-types';

export const PlanningBoardUnitOpContext = createContext<{
  minutes?: GrindingPlanningBoardResourceMinutesResponse;
  items: readonly GrindingPlanningBoardItem[];
  loading: boolean;
} | null>(null);

export type PlanningBoardUnitOpMutation = {
  onConflict: (message: string) => void;
  run: (item: GrindingPlanningBoardItem, save: (current: GrindingPlanningBoardItem) => Promise<SessakuPiecesMutationResponse>, configuresPart: boolean) => Promise<SessakuPiecesMutationResponse>;
};
export const PlanningBoardUnitOpMutationContext = createContext<PlanningBoardUnitOpMutation | null>(null);

const half = (value: number) => Math.round(value * 2) / 2;
export function unitOpDraft(total: number | null, count: number, registered: readonly { minutes: number }[]) {
  if (registered.length === count) return registered.map((op) => op.minutes);
  if (total === null || !Number.isFinite(total)) return Array.from({ length: count }, () => null);
  const minutes = Math.max(0.5, half(total / count));
  const last = total - minutes * (count - 1);
  return Array.from({ length: count }, (_, index) => last <= 0 ? total / count : index === count - 1 ? last : minutes);
}
export function unitOpGhost(original: number | null, values: readonly (number | null)[]) {
  if (original === null) return null;
  const empty = values.filter((value) => value === null).length;
  const remainder = original - values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  return empty && Number.isFinite(remainder) && remainder > 0 ? Math.min(100000, Math.max(0.5, half(remainder / empty))) : null;
}

function unitOpFailureMessage(error: unknown) {
  if (!isAxiosError(error)) return '保存できませんでした。時間をおいて再試行してください。';
  const code = error.response?.data?.errorCode;
  if (code === 'OPERATION_SPLIT_IN_USE') return '別のロットや対象外の台が工程で分かれています。先にまとめてください';
  if (code === 'OPERATION_NUMBER_LIMIT') return '工程をこれ以上増やせません。';
  return planningBoardWriteErrorMessage(error, '保存できませんでした。時間をおいて再試行してください。');
}

export function PlanningBoardUnitOpEditor({ item, canConfigure, disabled, onClose, onPending, onFailure }: {
  item: GrindingPlanningBoardItem; canConfigure: boolean; disabled: boolean; onClose: () => void;
  onPending: (pending: boolean) => void; onFailure: (failure: { message: string; isError: boolean } | null) => void;
}) {
  const context = useContext(PlanningBoardUnitOpContext) ?? { items: [item], loading: false };
  const { dueSource } = useContext(DScheduleMinutesContext);
  const base = useContext(LocalPieceBase);
  const offline = usePlanningBoardOffline();
  const pageMutation = useContext(PlanningBoardUnitOpMutationContext);
  const mutation = useConfigureKioskSessakuPieceOps(dueSource, Boolean(pageMutation));
  const { gate } = offline;
  // Freeze the definition snapshot until the dialog closes: concurrent edits must conflict.
  const [expectedSettingsVersion] = useState(() => context.minutes?.settingsVersion);
  const [saved] = useState(() => context.minutes?.values.find((value) => value.resourceCd === item.effectiveResourceCd && value.fhincd === item.fhincd.trim()));
  const [registered] = useState(() => [...(saved?.ops ?? [])].sort((a, b) => a.opNo - b.opNo));
  const siblings = context.items.filter((candidate) => candidate.pieceId === item.pieceId);
  const [original] = useState(() => item.opRange
    ? siblings.some((candidate) => candidate.unitRequiredMinutes != null) ? siblings.reduce((sum, candidate) => sum + (candidate.unitRequiredMinutes ?? 0), 0) : null
    : item.unitRequiredMinutes ?? (item.requiredMinutes == null ? null : Math.max(0, item.requiredMinutes - (item.setupMinutes ?? 0))));
  const total = registered.length ? registered.reduce((sum, op) => sum + op.minutes, 0) : original;
  const [values, setValues] = useState<(number | null)[]>(() => unitOpDraft(total, registered.length || 2, registered));
  const [invalid, setInvalid] = useState<number[]>([]);
  const ghost = unitOpGhost(original, values);
  const resolved = values.map((value) => value ?? ghost);
  const valid = !invalid.length && resolved.every((value) => value !== null && Number.isFinite(value) && value > 0) &&
    resolved.reduce<number>((sum, value) => sum + (value ?? 0), 0) <= 100000;
  const hasSplits = Boolean(item.opRange) || context.items.some((candidate) => candidate.parentItemId === item.parentItemId && candidate.opRange);
  const run = async (scope?: 'piece' | 'set') => {
    if (disabled || mutation.isPending || !gate.attemptLocal()) return;
    if (!scope && (!valid || !item.effectiveResourceCd)) return;
    const generation = gate.generation();
    onPending(true); onFailure(null);
    try {
      const latest = offline.localOperationEnabled ? context.items.find(row => row.itemId === item.itemId) : item;
      if (!latest || (offline.localOperationEnabled && (!latest.parentItemId || latest.pieceSetVersion == null ||
          latest.effectiveResourceCd !== item.effectiveResourceCd))) throw new PieceOperationBlockedError('保存中…');
      const common = { itemId: latest.itemId, itemRevision: latest.itemRevision, expectedPieceSetVersion: latest.pieceSetVersion! };
      const payload: SessakuPieceOpsConfigureRequest | SessakuPieceOpsClearRequest = scope ? { ...common, scope } : {
        ...common, resourceCd: item.effectiveResourceCd!, minutes: resolved as number[],
        expectedOpIds: registered.flatMap((op) => op.id ? [op.id] : []),
        expectedMinutes: saved ? { perUnitMinutes: saved.perUnitMinutes, setupMinutes: saved.setupMinutes,
          ops: registered.map((op) => ({ opNo: op.opNo, minutes: op.minutes, setupMinutes: op.setupMinutes ?? null })) } : null
      };
      if (offline.localOperationEnabled) {
        if (!base || !offline.outbox) throw new PieceOperationBlockedError('保存中…');
        if (!scope && (expectedSettingsVersion === undefined || offline.outbox.operations.some(op =>
          op.siteKey === base.siteKey && op.operationType === 'same-model-resource-groups'))) throw new PieceOperationBlockedError('保存中…');
        const local = { parentItemId: latest.parentItemId!, fhincd: latest.fhincd, dueSource: base.dueSource as 'excel' | 'scaw' };
        const input = { ...base, targetIds: [item.itemId] };
        await offline.outbox.enqueue('scope' in payload
          ? { ...input, operationType: 'piece/ops-clear', payload: { ...local, ...payload } }
          : { ...input, operationType: 'piece/ops-configure', payload: { ...local, ...payload, expectedSettingsVersion } });
        onClose();
        return;
      }
      const save = (current: GrindingPlanningBoardItem) => mutation.mutateAsync({
        ...payload, itemRevision: current.itemRevision, expectedPieceSetVersion: current.pieceSetVersion!
      });
      if (pageMutation) await pageMutation.run(item, save, !scope);
      else await gate.run(() => save(item));
      if (generation !== gate.generation()) return;
      if (offline.enabled) {
        const reads = pageMutation ? ['resource-minutes'] : ['board', 'load', 'resource-minutes'];
        void Promise.allSettled(reads.map((key) => offline.refreshRead(key)));
      }
      if (generation === gate.generation()) onClose();
    } catch (cause) {
      if (generation !== gate.generation()) return;
      const error = cause instanceof PlanningBoardOutboxPreconditionError ? new PieceOperationBlockedError(cause.message) : cause;
      if (error instanceof PieceOperationBlockedError) {
        if (error.failure) onFailure({ message: error.message, isError: true });
        return;
      }
      const message = unitOpFailureMessage(error);
      if (isPlanningBoardWriteConflict(error) && pageMutation?.onConflict) {
        pageMutation.onConflict(message);
        onClose();
      } else {
        if (offline.enabled && isPlanningBoardWriteConflict(error)) {
          await Promise.allSettled(['board', 'load', 'resource-minutes'].map((key) => offline.refreshRead(key)));
        }
        if (generation === gate.generation()) onFailure({ message, isError: true });
      }
    } finally { if (generation === gate.generation()) onPending(false); }
  };
  return <>
    {canConfigure && <>
      <div role="group" aria-label="工程の数" className="grid grid-cols-6 gap-1">
        {[1, 2, 3, 4, 5, 6].map((count) => <button type="button" key={count} aria-label={`${count}工程`} aria-pressed={values.length === count}
          disabled={disabled} onClick={() => { if (!gate.attemptLocal()) return; setValues(unitOpDraft(total, count, registered)); setInvalid([]); }}
          className={`flex min-h-14 min-w-0 flex-col items-center justify-center gap-2 rounded border-2 tabular-nums disabled:opacity-40 ${values.length === count ? 'border-emerald-400 text-emerald-400' : 'border-slate-600'}`}>
          <span aria-hidden="true" className="flex h-2 w-[30px] gap-0.5">{Array.from({ length: count }, (_, index) => <span key={index} className="min-w-0 flex-1 bg-current" />)}</span>{count}
        </button>)}
      </div>
      {values.map((value, index) => <div className="flex items-center gap-2" key={index}>
        <b className="w-11 shrink-0 whitespace-nowrap text-[15px] text-sky-300">{index + 1}工程</b>
        <PlanningBoardMinutesStepper label={`${index + 1}工程 1台`} value={value} ghost={ghost} disabled={disabled} positive
          invalid={invalid.includes(index) || (value === null ? ghost === null || ghost <= 0 : value <= 0)}
          onChange={(next, bad) => {
            setValues((previous) => previous.map((current, i) => i === index ? next : current));
            setInvalid((previous) => [...previous.filter((i) => i !== index), ...(bad ? [index] : [])]);
          }} />
      </div>)}
      <button type="button" disabled={disabled || !valid || values.length > 6 || !item.effectiveResourceCd} className="min-h-11 rounded border border-emerald-400 disabled:opacity-40" onClick={() => void run()}>{values.length}工程にする</button>
    </>}
    {item.opRange && <button type="button" disabled={disabled} className="min-h-11 rounded border border-emerald-400 disabled:opacity-40" onClick={() => void run('piece')}>まとめる</button>}
    {hasSplits && <button type="button" disabled={disabled} className="min-h-11 rounded border border-emerald-400 disabled:opacity-40" onClick={() => void run('set')}>全部まとめる</button>}
  </>;
}
