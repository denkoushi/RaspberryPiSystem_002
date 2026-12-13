import { TERMINAL_AGENT_ADMIN_LABELS } from '@raspi-system/shared-types';
import clsx from 'clsx';

import type { ClientPeripheralStatus, ClientStatusEntry } from '../../api/client';

/** 確認されていない外れが今も続いている機器があるか(報告が止まった端末・機器は数えない)。 */
export function hasOpenPeripheralAlert(status: ClientStatusEntry | null) {
  return Boolean(
    status &&
      !status.stale &&
      status.peripherals?.some((peripheral) => peripheral.state === 'disconnected' && peripheral.alertOpen && !peripheral.stale)
  );
}

const PERIPHERAL_LABELS: Record<string, string> = TERMINAL_AGENT_ADMIN_LABELS;

function peripheralChip(peripheral: ClientPeripheralStatus) {
  if (peripheral.stale) {
    return {
      title: '応答なし',
      chip: 'border-slate-300 bg-white text-slate-400',
      dot: 'border-[1.5px] border-slate-300'
    };
  }
  if (peripheral.state === 'connected') {
    return {
      title: 'つながっている',
      chip: 'border-slate-300 bg-slate-100 text-slate-900',
      dot: 'bg-emerald-600'
    };
  }
  if (peripheral.state === 'disconnected' && peripheral.alertOpen) {
    return { title: '外れている', chip: 'border-red-300 bg-red-100 text-red-700', dot: 'bg-red-600' };
  }
  if (peripheral.state === 'disconnected') {
    // 確認済みの外れと、警報を出していない外れ(初回から外れている・トルク)は同じ点線の札にする(決定14)。
    return {
      title: peripheral.acknowledged ? '外れている(確認済み)' : 'つながっていない',
      chip: 'border-dashed border-slate-400 bg-white text-slate-500 line-through',
      dot: 'border-[1.5px] border-slate-400'
    };
  }
  return {
    title: '待機中(使用権なし)',
    chip: 'border-slate-300 bg-slate-100 text-slate-600',
    dot: 'border-[1.5px] border-slate-400'
  };
}

export function PeripheralChips({ status }: { status: ClientStatusEntry | null }) {
  const peripherals = status?.peripherals ?? [];
  if (peripherals.length === 0) return null;
  if (status?.stale) return <>-</>;
  return (
    <span className="flex gap-1">
      {peripherals.map((peripheral) => {
        const style = peripheralChip(peripheral);
        return (
          <span
            key={peripheral.agent}
            title={style.title}
            className={clsx('flex items-center gap-[5px] rounded border px-2 py-0.5 text-xs font-bold', style.chip)}
          >
            <span aria-hidden="true" className={clsx('h-[7px] w-[7px] rounded-full', style.dot)} />
            {PERIPHERAL_LABELS[peripheral.agent] ?? peripheral.agent}
          </span>
        );
      })}
    </span>
  );
}
