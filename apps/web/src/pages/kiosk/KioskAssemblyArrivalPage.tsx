import { extractInspectionDrawingAsciiDigits } from '@raspi-system/shared-types';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { Fragment, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';

import { getKioskAssemblyArrivalStatus } from '../../api/domains/kiosk';
import { MaterialArrivalBadge, materialArrivalLabels } from '../../components/kiosk/MaterialArrivalBadge';
import { orderAssemblyArrivalParts, orderAssemblyArrivalSeibans } from '../../features/assembly/assemblyArrivalOrder';
import { KIOSK_ASSEMBLY_HOME_PATH } from '../../features/assembly/assemblyRoutes';
import { PLANNING_BOARD_KEY_CLASS } from '../../features/kiosk/grindingPlanningBoard/planningBoardKeyClass';
import { ASCENDING_DIGIT_KEYS, KioskDigitTenkey } from '../../features/kiosk/KioskDigitTenkey';
import { useProductionScheduleMacDeviceScope } from '../../features/kiosk/loadBalancing/useProductionScheduleMacDeviceScope';
import { useStoredToggleSet } from '../../hooks/useStoredToggleSet';

import type { AssemblyArrivalResource, AssemblyArrivalSeiban, MaterialArrivalStatus } from '@raspi-system/shared-types';

const SEARCH_MODES = ['製番', '機種名'] as const;
const SEARCH_KEY_CLASS = `h-[30px] w-10 ${PLANNING_BOARD_KEY_CLASS}`;
const RESOURCES = [
  { code: 'KUMITATE2', name: '組立2' },
  { code: 'KUMITATE1', name: '組立1' }
] as const;
const COUNT_STATUSES = ['ordered', 'unordered', 'partial'] as const;
const BAR_COLORS: Record<MaterialArrivalStatus, string> = {
  received: 'bg-emerald-500',
  partial: 'bg-amber-500',
  ordered: 'bg-rose-500',
  unordered: 'bg-slate-500'
};
const BAR_STATUSES = ['received', 'partial', 'ordered', 'unordered'] as const;
const PANEL_CLASS = 'min-h-0 min-w-0 max-h-full self-start rounded-lg border border-white/10 bg-slate-800';
const BADGE_CLASS = '!px-[3px] !text-[10.5px]';

const pickedSeibanOptions = {
  parse: (stored: unknown) => {
    const saved = stored as { schemaVersion?: unknown; fseibans?: unknown } | null;
    return saved?.schemaVersion === 1 && Array.isArray(saved.fseibans)
      ? saved.fseibans.filter((value): value is string => typeof value === 'string')
      : [];
  },
  serialize: (fseibans: readonly string[]) => ({ schemaVersion: 1, fseibans })
};

function AssemblyArrivalRow({ row, picked, selected, onToggle, onSelect }: {
  row: AssemblyArrivalSeiban;
  picked: boolean;
  selected: boolean;
  onToggle: () => void;
  onSelect: () => void;
}) {
  const { counts, total } = row;
  return (
    <li className={clsx(
      'mb-1 grid grid-cols-[24px_minmax(0,1fr)] gap-1 rounded border border-white/[.06] px-2 py-1 last:mb-0',
      selected ? 'bg-[#1e3a5f] outline outline-2 -outline-offset-2 outline-sky-400'
        : picked ? 'bg-cyan-400/[.08]' : 'bg-slate-800/80'
    )}>
      <label className="-my-1 -ml-1.5 flex h-[30px] w-[30px] cursor-pointer items-center justify-center">
        <input type="checkbox" checked={picked} onChange={onToggle} aria-label={`${row.fseiban} をチェック`}
          className="m-0 h-5 w-5 cursor-pointer accent-cyan-400" />
      </label>
      <button type="button" aria-pressed={selected} onClick={onSelect} className="min-w-0 text-left">
        <span className="flex min-h-[22px] items-center gap-1 whitespace-nowrap">
          <span className="font-mono text-sm font-semibold text-white/85">{row.fseiban}</span>
          <span className="ml-auto flex shrink-0 items-center gap-[3px]">
            <span className="font-mono text-[15px] font-semibold">
              {counts.received}<span className="text-[11px] text-white/55">/{total}</span>
            </span>
            <span aria-hidden="true" className="flex h-1.5 w-[26px] shrink-0 overflow-hidden rounded bg-slate-700">
              {total > 0 && BAR_STATUSES.map(status => counts[status] > 0 && (
                <span key={status} className={BAR_COLORS[status]} style={{ width: `${counts[status] / total * 100}%` }} />
              ))}
            </span>
            {COUNT_STATUSES.map(status => counts[status] > 0 && (
              <MaterialArrivalBadge key={status} status={status} className={BADGE_CLASS}
                label={`${status === 'partial' ? '一部' : materialArrivalLabels[status]} ${counts[status]}`} />
            ))}
          </span>
        </span>
        <span className="block break-words text-[13px] leading-[1.2] text-white/80">{row.machineName}</span>
      </button>
    </li>
  );
}

function AssemblyArrivalDetails({ row }: { row: AssemblyArrivalSeiban }) {
  const parts = useMemo(() => orderAssemblyArrivalParts(row.parts), [row.parts]);
  return (
    <section aria-label="詳細" className={clsx(PANEL_CLASS, 'flex flex-col overflow-hidden')}>
      <div className="shrink-0 border-b border-white/10 px-2 pb-2.5 pt-2">
        <h2 className="font-mono text-2xl font-semibold leading-tight">{row.fseiban}</h2>
        <p className="mt-0.5 break-words text-[15px] text-white/70">{row.machineName}</p>
      </div>
      <div className="min-h-0 overflow-auto px-2 pb-12 pt-1.5">
        <div className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-[3px] text-[15px]">
          <span className="col-start-4 text-xs text-white/60">更新日</span>
          {parts.map(part => (
            <Fragment key={part.code}>
              <span className="col-start-1">
                <MaterialArrivalBadge status={part.status} label={materialArrivalLabels[part.status]} className={BADGE_CLASS} />
              </span>
              <span className="whitespace-nowrap rounded-[3px] border border-white/20 px-[3px] text-[10px] text-white/50">
                {part.isMaterial ? '材料' : '部品'}
              </span>
              <span className="[overflow-wrap:anywhere]">{part.name}</span>
              <span className="whitespace-nowrap font-mono text-sm text-white/75">
                {part.updatedAt ? part.updatedAt.slice(0, 10).replaceAll('-', '/') : '—'}
              </span>
              <span className="whitespace-nowrap font-mono text-[13px] text-white/70">{part.code}</span>
            </Fragment>
          ))}
        </div>
      </div>
    </section>
  );
}

export function KioskAssemblyArrivalPage() {
  const { scopeParams, scopeEnabled } = useProductionScheduleMacDeviceScope();
  const { data, isError } = useQuery({
    queryKey: ['kiosk', 'assembly', 'arrival-status', scopeParams],
    queryFn: ({ signal }) => getKioskAssemblyArrivalStatus(scopeParams, signal),
    enabled: scopeEnabled,
    refetchInterval: 5 * 60_000
  });
  const [searchMode, setSearchMode] = useState<(typeof SEARCH_MODES)[number]>('製番');
  const [searchValue, setSearchValue] = useState('');
  const [selection, setSelection] = useState<{ resource: AssemblyArrivalResource; fseiban: string } | null>(null);
  const { values: picked, toggle } = useStoredToggleSet('kiosk-assembly-arrival-picked-seibans', pickedSeibanOptions);
  const first = data?.boards.KUMITATE2[0] ?? data?.boards.KUMITATE1[0];
  const firstResource = data?.boards.KUMITATE2.length ? 'KUMITATE2' : 'KUMITATE1';
  const selected = selection && data?.boards[selection.resource].find(row => row.fseiban === selection.fseiban);
  const detail = selected || first;
  const detailResource = selected && selection ? selection.resource : firstResource;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-slate-900 text-white">
      <div className="flex shrink-0 items-center gap-1 overflow-x-auto px-2.5 py-2">
        <h1 className="ml-0.5 mr-3 shrink-0 whitespace-nowrap text-xl font-bold">入荷状況</h1>
        <div className="flex h-[30px] shrink-0 overflow-hidden rounded-lg border border-slate-600">
          {SEARCH_MODES.map(mode => (
            <button key={mode} type="button" aria-pressed={searchMode === mode} onClick={() => setSearchMode(mode)}
              className={clsx('whitespace-nowrap px-3 text-sm font-bold', searchMode === mode ? 'bg-slate-200 text-slate-950' : 'text-slate-400')}>
              {mode}
            </button>
          ))}
        </div>
        <div aria-live="polite" className={clsx(
          'mx-1 flex h-[30px] w-28 shrink-0 items-center overflow-hidden whitespace-nowrap rounded-md border bg-slate-900 px-2 font-mono text-sm',
          searchValue ? 'border-emerald-400 ring-1 ring-emerald-400/20' : 'border-slate-700 text-slate-500'
        )}>
          {searchValue || '—'}
        </div>
        <KioskDigitTenkey value={searchValue} onChange={setSearchValue} digits={ASCENDING_DIGIT_KEYS} maxLength={100}
          showBackspace showReset resetLabel="↺" className="flex shrink-0 gap-1" keyClassName={SEARCH_KEY_CLASS} resetClassName={SEARCH_KEY_CLASS} />
        <div className="ml-auto shrink-0 whitespace-nowrap pl-4 font-mono text-[22px] font-bold">
          {data ? data.asOfDate.replaceAll('-', '/') : '—'}<span className="ml-1 font-sans text-base">現在</span>
        </div>
        <Link to={KIOSK_ASSEMBLY_HOME_PATH} className="ml-3 flex h-9 shrink-0 items-center rounded-md border border-white/30 px-3.5 text-[15px] font-semibold hover:bg-slate-800">
          組立へ戻る
        </Link>
      </div>
      {isError && <p role="alert" className="px-2.5 text-sm text-rose-200">取得失敗</p>}
      <div className="grid min-h-0 flex-1 grid-cols-[.88fr_.88fr_1.24fr] gap-2.5 px-2.5 pb-2.5">
        {RESOURCES.map(({ code, name }) => {
          const matching = (data?.boards[code] ?? []).filter(row => !searchValue || (searchMode === '製番'
            ? row.fseiban
            : extractInspectionDrawingAsciiDigits(row.machineName.normalize('NFKC'))).includes(searchValue));
          const rows = orderAssemblyArrivalSeibans(matching, picked);
          return (
            <section key={code} aria-label={name} className={clsx(PANEL_CLASS, 'overflow-auto p-2')}>
              <h2 className="mx-0.5 mb-1.5 flex items-baseline gap-2">
                <span className="font-mono text-[15px] font-medium">{code}</span>
                <span className="text-xs text-white/75">{name}</span>
              </h2>
              <ul>
                {rows.map(row => (
                  <AssemblyArrivalRow key={row.fseiban} row={row} picked={picked.has(row.fseiban)}
                    selected={detailResource === code && detail?.fseiban === row.fseiban}
                    onToggle={() => toggle(row.fseiban)} onSelect={() => setSelection({ resource: code, fseiban: row.fseiban })} />
                ))}
              </ul>
              {data && !rows.length && <p className="px-1 py-1.5 text-[13px] text-white/45">該当なし</p>}
            </section>
          );
        })}
        {detail && <AssemblyArrivalDetails key={`${detailResource}:${detail.fseiban}`} row={detail} />}
      </div>
    </div>
  );
}
