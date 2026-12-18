import clsx from 'clsx';
import { useId, useRef, useState } from 'react';

import { Button } from '../../../components/ui/Button';
import { Input } from '../../../components/ui/Input';
import { formatResourceCdWithJapaneseNames, formatResourceJapaneseNames } from '../../kiosk/leaderOrderBoard/formatResourceCdWithJapaneseNames';

import { inspectionDrawingSopTargetProps } from './inspectionDrawingSopAnnotations';

import type { InspectionDrawingResourceCdSelectOption } from './InspectionDrawingResourceCdSelect';

type Props = {
  values: string[];
  options: ReadonlyArray<InspectionDrawingResourceCdSelectOption>;
  resourceNameMap: Readonly<Record<string, string[]>>;
  conflictingValues?: ReadonlySet<string>;
  loadConflictingResourceCds: () => Promise<string[]>;
  onRemove?: (value: string) => void;
  onAdd: (values: string[]) => void | Promise<void>;
  disabled?: boolean;
};

export function InspectionDrawingResourceCdMultiSelect({
  values,
  options,
  resourceNameMap,
  conflictingValues,
  loadConflictingResourceCds,
  onRemove,
  onAdd,
  disabled = false
}: Props) {
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const requestId = useRef(0);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [checks, setChecks] = useState<{
    load: Props['loadConflictingResourceCds'];
    conflicts: ReadonlySet<string>;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const conflicts = checks?.load === loadConflictingResourceCds ? checks.conflicts : null;

  const openPanel = async () => {
    const id = ++requestId.current;
    setQuery('');
    setPicked([]);
    setChecks(null);
    setError(null);
    setOpen(true);
    try {
      const resourceCds = await loadConflictingResourceCds();
      if (requestId.current === id) {
        setChecks({ load: loadConflictingResourceCds, conflicts: new Set(resourceCds) });
      }
    } catch {
      if (requestId.current === id) setError('資源の重複確認に失敗しました。');
    }
  };

  const close = () => {
    requestId.current += 1;
    setOpen(false);
    triggerRef.current?.focus();
  };
  const availablePicks = picked.filter((value) => conflicts?.has(value) === false && !values.includes(value));
  const add = async () => {
    setSubmitting(true);
    setError(null);
    try {
      await onAdd(availablePicks);
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : '資源追加に失敗しました。');
    } finally {
      setSubmitting(false);
    }
  };
  const filter = query.trim().toLowerCase();

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[0.9rem] font-semibold text-slate-400">資源</span>
      {values.map((value) => {
        const conflicting = conflictingValues?.has(value);
        return (
          <span
            key={value}
            title={formatResourceCdWithJapaneseNames(value, resourceNameMap)}
            className={clsx(
              'inline-flex min-h-9 items-center gap-1.5 rounded-md border pl-2.5 text-[0.95rem]',
              onRemove ? 'pr-1' : 'pr-2.5',
              conflicting ? 'border-rose-300/60 bg-rose-950/50 text-rose-100' : 'border-cyan-300/40 bg-cyan-950/60 text-cyan-100'
            )}
          >
            <b>{value}</b>
            {values.length < 3 ? formatResourceJapaneseNames(resourceNameMap[value]) : null}
            {onRemove ? (
              <button type="button" aria-label={`${value} を外す`} className="size-8 rounded hover:bg-white/10"
                disabled={disabled || submitting} onClick={() => onRemove(value)}>
                ×
              </button>
            ) : null}
          </span>
        );
      })}
      <div className="relative">
        <Button
          {...inspectionDrawingSopTargetProps('add-group-resource')}
          ref={triggerRef}
          type="button"
          variant="ghostOnDark"
          className={clsx('min-h-11 px-3.5', open && '!bg-cyan-400/20')}
          disabled={disabled || submitting}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={open ? close : () => void openPanel()}
        >
          ＋ 資源追加
        </Button>
        {open && !disabled ? (
          <div
            id={panelId}
            role="dialog"
            aria-label="資源追加"
            aria-busy={!conflicts && !error}
            className="absolute left-0 top-full z-30 mt-1.5 grid w-[min(380px,calc(100vw-1rem))] gap-1.5 rounded-lg border border-white/25 bg-slate-900 p-2 shadow-xl"
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !submitting) {
                e.stopPropagation();
                close();
              }
            }}
          >
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="資源CD・名前で絞り込み"
              placeholder="資源CD・名前で絞り込み"
              className="h-10 !border-white/20 !bg-slate-950 !text-white"
            />
            <div className="max-h-44 overflow-y-auto">
              {options.filter(({ value, label }) => !values.includes(value) && label.toLowerCase().includes(filter)).map(({ value }) => {
                const conflict = conflicts?.has(value) === true;
                const checked = availablePicks.includes(value);
                return (
                  <label key={value} className={clsx(
                    'flex min-h-11 items-center gap-2.5 rounded-md px-2.5 text-[0.95rem]',
                    checked && 'bg-cyan-400/15',
                    conflict && 'opacity-60'
                  )}>
                    <input
                      type="checkbox"
                      className="size-5 shrink-0 accent-cyan-300"
                      disabled={!conflicts || conflict || submitting}
                      checked={checked}
                      onChange={() => setPicked((previous) =>
                        checked ? previous.filter((cd) => cd !== value) : [...previous, value]
                      )}
                    />
                    <b>{value}</b>
                    <span className="text-slate-300">{formatResourceJapaneseNames(resourceNameMap[value])}</span>
                    {conflict ? <span className="ml-auto shrink-0 text-xs text-amber-300">別テンプレあり</span> : null}
                  </label>
                );
              })}
            </div>
            {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : null}
            <div className="flex justify-end gap-1.5">
              <Button type="button" variant="ghostOnDark" className="min-h-11" disabled={submitting} onClick={close}>
                閉じる
              </Button>
              <Button type="button" variant="secondary" className="min-h-11"
                disabled={submitting || availablePicks.length === 0} onClick={() => void add()}>
                {submitting ? '追加中…' : '追加'}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
