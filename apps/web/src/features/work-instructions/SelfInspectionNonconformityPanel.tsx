import { useId, useMemo, useState, type CSSProperties } from 'react';

import { collapseNonconformitiesForDisplay } from './selfInspectionNonconformityDisplay';

import type { SelfInspectionNonconformity } from '../../api/domains/self-inspection-nonconformities';

export type SelfInspectionNonconformityPanelProps = {
  items?: ReadonlyArray<SelfInspectionNonconformity>;
  isLoading?: boolean;
  errorMessage?: string;
  onRetry?: () => void;
  /** `rail` renders a compact icon button for the manual page rail; its panel opens to the rail's left. */
  variant?: 'header' | 'rail' | 'strip';
  /** `strip` only: computes the fixed panel position from the button when it opens. */
  panelStyle?: (button: HTMLButtonElement, count: number) => CSSProperties;
};

const fields: ReadonlyArray<{
  key: keyof Omit<SelfInspectionNonconformity, 'id' | 'process'>;
  label: string;
  emptyValue?: string;
}> = [
  { key: 'discoveredOn', label: '発見日' },
  { key: 'originDepartmentName', label: '起因部署' },
  { key: 'remarks', label: '備考' },
  { key: 'nonconformityContent', label: '不適合内容' },
  { key: 'dispositionContent', label: '処置内容' },
  { key: 'correctiveContent1', label: '是正内容1' },
  { key: 'correctiveContent2', label: '是正内容2' },
  { key: 'partName', label: '部品名', emptyValue: '未登録' },
  { key: 'machineName', label: '機種名', emptyValue: '未登録' }
];

const processLabels = { grinding: '研削', cutting: '切削', unknown: '読み取れない' } as const;

function displayValue(value: string | null | undefined, emptyValue = '—'): string {
  const trimmed = value?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : emptyValue;
}

/**
 * Collapsed-by-default kiosk panel for the persisted nonconformity read model.
 * The expanded content is absolutely positioned so the work-instruction
 * photo grid keeps its existing size and responsive layout.
 */
export function SelfInspectionNonconformityPanel({
  items = [],
  isLoading = false,
  errorMessage,
  onRetry,
  variant = 'header',
  panelStyle
}: SelfInspectionNonconformityPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [stripStyle, setStripStyle] = useState<CSSProperties>();
  const panelId = useId();
  const displayItems = useMemo(() => collapseNonconformitiesForDisplay(items), [items]);
  const countLabel = displayItems.length > 0 ? `（${displayItems.length}件）` : '';

  // A successful empty response is intentionally silent.  The viewer should
  // not reserve a header control for parts with no active cases.
  if (displayItems.length === 0 && !isLoading && !errorMessage) return null;

  return (
    <div className={variant === 'strip' ? 'sticky right-0 z-30 order-last ml-auto shrink-0 rounded-md bg-slate-950' : 'relative shrink-0'}>
      {variant === 'rail' ? (
        <button
          type="button"
          className="relative flex min-h-14 w-[52px] flex-col items-center justify-center gap-0.5 rounded-[10px] border border-amber-300/50 bg-amber-300/10 text-[11px] font-bold text-amber-100 hover:bg-amber-300/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
          aria-label={`不適合情報${countLabel}`}
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={() => setExpanded((current) => !current)}
        >
          <svg aria-hidden="true" className="h-[22px] w-[22px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2}><path d="M12 3l10 18H2L12 3z" /><path d="M12 10v5M12 18h.01" /></svg>
          不適合
          {displayItems.length > 0 ? <span aria-hidden="true" className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-amber-400 px-1 text-[11px] leading-none text-slate-950">{displayItems.length}</span> : null}
        </button>
      ) : (
        <button
          type="button"
          className="min-h-11 shrink-0 rounded-md border border-amber-300/50 bg-amber-300/10 px-3 text-sm font-bold text-amber-100 hover:bg-amber-300/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={(event) => {
            if (variant === 'strip' && !expanded) setStripStyle(panelStyle?.(event.currentTarget, displayItems.length));
            setExpanded((current) => !current);
          }}
        >
          不適合情報{countLabel}
        </button>
      )}

      {expanded ? (
        <SelfInspectionNonconformityWindow
          id={panelId}
          items={displayItems}
          isLoading={isLoading}
          errorMessage={errorMessage}
          onRetry={onRetry}
          columns={variant === 'strip'}
          className={variant === 'strip' ? 'fixed z-20' : variant === 'rail' ? 'fixed right-[4.75rem] top-2 max-h-[calc(100dvh-1rem)] z-20' : 'absolute right-0 top-[calc(100%+0.5rem)] max-h-[calc(100dvh-7rem)] z-20'}
          style={variant === 'strip' ? stripStyle : undefined}
          onClose={() => setExpanded(false)}
        />
      ) : null}
    </div>
  );
}

type SelfInspectionNonconformityWindowProps = Pick<SelfInspectionNonconformityPanelProps, 'isLoading' | 'errorMessage' | 'onRetry'> & {
  id?: string;
  /** Already collapsed for display. */
  items: ReadonlyArray<SelfInspectionNonconformity>;
  /** Lays the cases out side by side, at most two. */
  columns: boolean;
  className: string;
  style?: CSSProperties;
  onClose: () => void;
};

export function SelfInspectionNonconformityWindow({ id, items, isLoading, errorMessage, onRetry, columns, className, style, onClose }: SelfInspectionNonconformityWindowProps) {
  const countLabel = items.length > 0 ? `（${items.length}件）` : '';
  return (
    <aside
      id={id}
      className={`${className} flex w-[min(90vw,34rem)] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-lg border border-amber-300/50 bg-slate-950/95 text-white shadow-2xl`}
      role="region"
      aria-label="不適合情報"
      style={style}
    >
      <div className="flex min-h-12 shrink-0 items-center justify-between gap-2 border-b border-white/15 bg-slate-900 px-3 py-2">
        <h3 className="min-w-0 truncate text-sm font-bold text-amber-100">
          不適合情報{countLabel}
        </h3>
        <button
          type="button"
          className="min-h-11 min-w-11 shrink-0 rounded-md border border-white/25 px-2 text-xs font-bold text-white hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
          onClick={onClose}
          aria-label="不適合情報を閉じる"
        >
          閉じる
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {isLoading ? (
          <p className="text-sm font-semibold text-white/65" role="status">
            不適合情報を読み込み中…
          </p>
        ) : errorMessage ? (
          <div className="space-y-3" role="alert">
            <p className="text-sm font-semibold text-rose-100">{errorMessage}</p>
            {onRetry ? (
              <button
                type="button"
                className="min-h-11 rounded-md border border-rose-200/60 px-3 text-sm font-bold text-rose-100 hover:bg-rose-200/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
                onClick={onRetry}
              >
                再試行
              </button>
            ) : null}
          </div>
        ) : items.length === 0 ? (
          <p className="text-sm font-semibold text-white/65">
            この部品の不適合情報はありません
          </p>
        ) : (
          <div
            className={columns ? 'grid gap-3' : 'space-y-3'}
            style={columns ? { gridTemplateColumns: `repeat(${Math.min(2, items.length)}, minmax(0, 1fr))` } : undefined}
            role="list"
            aria-label="不適合情報一覧"
          >
            {items.map((item, index) => (
              <article
                key={item.id}
                className="rounded-md border border-white/15 bg-slate-900/70 p-3"
                role="listitem"
                aria-label={`不適合情報 ${index + 1}`}
              >
                <dl className="grid grid-cols-[minmax(7.5rem,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm leading-5">
                  {item.process ? (
                    <div className="contents">
                      <dt className="font-semibold text-white/60">工程</dt>
                      <dd className="min-w-0 font-semibold text-white">{processLabels[item.process]}</dd>
                    </div>
                  ) : null}
                  {fields.map(({ key, label, emptyValue }) => (
                    <div key={key} className="contents">
                      <dt className="font-semibold text-white/60">{label}</dt>
                      <dd className="min-w-0 whitespace-pre-wrap break-words font-semibold text-white">
                        {displayValue(item[key], emptyValue)}
                      </dd>
                    </div>
                  ))}
                </dl>
              </article>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
