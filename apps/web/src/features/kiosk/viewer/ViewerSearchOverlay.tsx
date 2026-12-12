import { useMemo, useState } from 'react';

import { haizenShelfName } from '../haizen/haizenShelfName';
import { normalizeMachineName } from '../productionSchedule/machineName';

import { alnumRows, dakuten, handakuten, kanaRows, matchesViewerSearch, normalizeViewerValue, normalizeViewerWords, pressViewerKey, viewerNextChars, viewerSearchFields, viewerShelfKeyRows } from './viewerSearch';

import type { ViewerSearchEntry, ViewerSearchWords } from './viewerSearch';
import type { RegisteredShelfEntryDto } from '../../mobile-placement/registeredShelves/types';
import type { ReactElement } from 'react';

/** Drawing every row would make each key press slow on the tablet. */
export const MAX_SHOWN_HITS = 100;
const BLANK = '\u3000';
export const keyBase = 'h-[60px] rounded-[10px] border border-inv-line2 bg-inv-s2 p-0 font-extrabold disabled:border-[#141a24] disabled:bg-transparent disabled:text-[#3a4558]';
const functionKeys = new Set(['゛', '゜', 'ー', '-', 'クリア', '⌫']);

export function ViewerSearchKeyboard({ keys, isEnabled, onKey, large = false, compact = false }: {
  keys: string[]; isEnabled: (key: string) => boolean; onKey: (key: string) => void; large?: boolean; compact?: boolean;
}) {
  const base = large ? keyBase + ' !h-[68px]' : compact ? keyBase + ' !h-[52px]' : keyBase;
  return <div className={large ? 'grid grid-cols-10 gap-2' : compact ? 'grid grid-cols-[repeat(10,minmax(0,52px))] gap-1.5' : 'grid grid-cols-10 gap-1.5'}>
    {keys.map((key, position) => key === BLANK
      ? <button key={position} type="button" tabIndex={-1} aria-hidden="true" disabled className={`${base} invisible`} />
      : <button key={position} type="button" aria-label={key === '⌫' ? '1文字消す' : undefined} disabled={!isEnabled(key)} onClick={() => onKey(key)}
        className={`${base} ${functionKeys.has(key) ? `${key === 'クリア' && !large ? (compact ? 'text-sm' : 'text-lg') : compact ? 'text-lg' : 'text-xl'} text-[#c9d2e0]` : large ? 'text-[32px] text-inv-text' : compact ? 'text-[22px] text-inv-text' : 'text-2xl text-inv-text'}`}>{key}</button>)}
  </div>;
}

type SearchKeyboardProps<F extends string, E extends Record<F, string>> = {
  fields: [F, string][];
  index: E[];
  initialWords: Record<F, string>;
  /** Own key rows of a field (the 棚 keyboard); null uses the かな / 英数 keyboard. */
  fieldKeys?: (field: F) => string[][] | null;
  renderHit: (entry: E, words: Record<F, string>) => ReactElement;
  onClose: (words: Record<F, string>) => void;
  /** Mouse screens: fixed 52px keys in a panel the caller sizes, instead of filling the screen. */
  compact?: boolean;
};

type SearchPanelProps<F extends string> = Omit<SearchKeyboardProps<F, Record<F, string>>, 'initialWords' | 'renderHit'> & {
  words: Record<F, string>;
  onChange: (words: Record<F, string>) => void;
  defaultField: F;
  clearField?: F;
  kanaFields?: readonly F[];
  normalize?: (value: string) => string;
  alphanumericRows?: string[][];
  className?: string;
  closeLabel?: string;
};

export function SearchKeyboardPanel<F extends string>({
  fields, index, words, onChange, onClose, fieldKeys, defaultField, clearField = defaultField, kanaFields, normalize,
  alphanumericRows = alnumRows, className = '', closeLabel = 'やめる', compact = false,
}: SearchPanelProps<F>) {
  const [active, setActive] = useState(defaultField);
  const [kana, setKana] = useState(() => kanaFields?.includes(defaultField) ?? true);
  const nextChars = useMemo(() => viewerNextChars(index, words, active, normalize), [index, words, active, normalize]);
  const word = words[active];
  const last = word.slice(-1);
  const hasAnyWord = fields.some(([field]) => words[field]);
  const ownKeys = fieldKeys?.(active) ?? null;
  const beforeLast = useMemo(() => normalize && (dakuten[last] || handakuten[last])
    ? viewerNextChars(index, { ...words, [active]: word.slice(0, -1) }, active, normalize)
    : null, [index, words, active, word, last, normalize]);
  const isEnabled = (key: string) => {
    if (key === '゛' || key === '゜') {
      const changed = (key === '゛' ? dakuten : handakuten)[last];
      return Boolean(changed && (!normalize || beforeLast?.has(normalize(changed))));
    }
    if (key === '⌫' || (!normalize && (key === 'ー' || key === '-'))) return word !== '';
    if (key === 'クリア') return hasAnyWord;
    const compare = normalize ?? normalizeViewerValue;
    return nextChars.has(compare(key)[0])
      || Boolean(normalize && (nextChars.has(dakuten[key]) || nextChars.has(handakuten[key])));
  };
  const press = (key: string) => {
    if (key === 'クリア') {
      onChange(Object.fromEntries(fields.map(([field]) => [field, ''])) as Record<F, string>);
      setActive(clearField);
      if (kanaFields) setKana(kanaFields.includes(clearField));
      return;
    }
    onChange({ ...words, [active]: key === '⌫' ? word.slice(0, -1) : pressViewerKey(word, key) });
  };
  const keys = (ownKeys ?? (kana ? kanaRows : alphanumericRows)).flat();
  return <div className={`flex shrink-0 flex-col gap-2 bg-[#0b1019] px-3 pb-3.5 pt-2.5 ${className}`}>
      <div className="flex items-center gap-2">
        <div role="group" aria-label="探す項目" className={`grid min-w-0 flex-1 gap-1.5 ${compact ? 'grid-cols-4' : 'grid-cols-5'}`}>
          {fields.map(([field, label]) => {
            const on = active === field;
            const labelColor = on ? 'text-[#c4baff]' : 'text-inv-muted';
            return <button key={field} type="button" aria-pressed={on} onClick={() => { setActive(field); if (kanaFields) setKana(kanaFields.includes(field)); }}
              className={`flex ${compact ? 'h-[52px]' : 'h-[60px]'} min-w-0 flex-col justify-center rounded-xl border-2 px-2.5 py-0.5 text-left ${on ? 'border-inv-violet bg-inv-violet/[.12]' : 'border-inv-line2 bg-[#090d14]'}`}>
              {words[field]
                ? <><span className={`${compact ? 'text-[13px]' : 'text-[15px]'} font-bold ${labelColor}`}>{label}</span><span className={`truncate ${compact ? 'text-[17px]' : 'text-[22px]'} font-extrabold leading-tight text-inv-text`}>{words[field]}</span></>
                : <span className={`${compact ? 'text-base' : 'text-lg'} font-bold ${labelColor}`}>{label}</span>}
            </button>;
          })}
        </div>
        <button type="button" className={`${compact ? 'h-[52px] w-16 text-[17px]' : 'h-14 w-[76px] text-xl'} shrink-0 rounded-xl border border-inv-line2 bg-inv-s2 p-0 font-extrabold text-inv-text disabled:border-[#141a24] disabled:bg-transparent disabled:text-[#3a4558]`} disabled={ownKeys !== null} onClick={() => setKana(value => !value)}>{kana ? '英数' : 'かな'}</button>
        <button type="button" aria-label={closeLabel} className={`${compact ? 'h-[52px] w-[52px] text-[26px]' : 'h-14 w-[60px] text-[30px]'} shrink-0 rounded-xl border border-inv-line2 bg-inv-s2 p-0 font-bold text-inv-text`} onClick={() => onClose(words)}>×</button>
      </div>
      <ViewerSearchKeyboard keys={keys} isEnabled={isEnabled} onKey={press} compact={compact} />
  </div>;
}

export function SearchKeyboardOverlay<F extends string, E extends Record<F, string>>({ fields, index, initialWords, fieldKeys, renderHit, onClose, compact = false }: SearchKeyboardProps<F, E>) {
  const [words, setWords] = useState(initialWords);
  const [initialField] = useState(() => fields.find(([field]) => !initialWords[field])?.[0] ?? fields[0][0]);
  const hits = useMemo(() => { const needles = normalizeViewerWords(words); return index.filter(entry => matchesViewerSearch(entry, needles)); }, [index, words]);
  return <div className={compact ? 'flex flex-col bg-[#050810]' : 'absolute inset-0 z-10 flex flex-col bg-[#050810]'}>
    <div className={compact ? 'h-[336px] overflow-y-auto border-b border-inv-line' : 'min-h-0 flex-1 overflow-y-auto border-b border-inv-line'}>
      {hits.slice(0, MAX_SHOWN_HITS).map(entry => renderHit(entry, words))}
    </div>
    <SearchKeyboardPanel fields={fields} index={index} words={words} onChange={setWords} onClose={onClose} fieldKeys={fieldKeys}
      defaultField={initialField} clearField={fields[0][0]} compact={compact} />
  </div>;
}

type Props = {
  index: ViewerSearchEntry[];
  shelves: RegisteredShelfEntryDto[];
  initialWords: ViewerSearchWords;
  onPick: (words: ViewerSearchWords, shelfCode: string, rowId: string) => void;
  onClose: () => void;
};

export function ViewerSearchOverlay({ index, shelves, initialWords, onPick, onClose }: Props) {
  const shelfNames = useMemo(() => new Map(shelves.map(shelf => [shelf.shelfCodeRaw, haizenShelfName(shelf)])), [shelves]);
  const shelfKeys = useMemo(() => viewerShelfKeyRows(shelves), [shelves]);
  return <SearchKeyboardOverlay fields={viewerSearchFields} index={index} initialWords={initialWords} onClose={onClose}
    fieldKeys={field => field === 'shelf' ? shelfKeys : null}
    renderHit={({ row }, words) =>
      <button key={row.id} type="button" onClick={() => onPick(words, row.shelfCodeRaw, row.id)} className="grid w-full grid-cols-[minmax(0,1fr)_210px] items-center gap-3 border-0 border-b border-inv-line bg-transparent px-4 py-3 text-left text-inv-text">
        <span className="min-w-0"><span className="block truncate text-2xl font-black">{row.fhinmei || '—'}</span><span className="text-lg text-inv-muted">製番 <b className="font-mono text-inv-text">{row.fseiban || '—'}</b>{'\u3000'}{normalizeMachineName(row.machineName)}</span></span>
        <span className="text-right text-[22px] font-extrabold text-inv-amber">{shelfNames.get(row.shelfCodeRaw) ?? row.shelfCodeRaw}</span>
      </button>} />;
}
