import { useLayoutEffect, useMemo, useRef, useState } from 'react';

import { BLANK_KEY, pressViewerKey, kanaRows } from '../viewer/viewerSearch';

import {
  tagDeskKeyChecker,
  tagDeskNumberKeyRows,
  tagDeskOrgKeyRows,
  tagDeskSearchFields,
  type TagDeskSearchEntry,
  type TagDeskSearchField,
  type TagDeskSearchWords
} from './tagDeskSearch';

const KANA_KEY_ROWS = kanaRows.slice(0, 6).map((row, index) => (index === 5 ? [...row.slice(0, 3), ...Array<string>(7).fill(BLANK_KEY)] : row));
const WIDTH = 620;

type Props = {
  /** Closed windows stay mounted (hidden), so the position and the chosen field are kept. */
  open: boolean;
  words: TagDeskSearchWords;
  onWords: (words: TagDeskSearchWords) => void;
  entries: TagDeskSearchEntry[];
  onClose: () => void;
};

const sideClass = 'h-16 rounded-xl border border-[#2a3a50] bg-[#151d2a] font-extrabold text-[#c9d2e0] disabled:cursor-default disabled:border-[#141a24] disabled:bg-transparent disabled:text-[#3a4558]';

/** Floating keyboard window: the list behind it stays visible and usable. */
export function TagDeskSearchWindow({ open, words, onWords, entries, onClose }: Props) {
  const [field, setField] = useState<TagDeskSearchField>('yomi');
  const [pos, setPos] = useState({ x: 36, y: 120 });
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const orgRows = useMemo(() => tagDeskOrgKeyRows(entries), [entries]);
  const keyRows = field === 'code' ? tagDeskNumberKeyRows : field === 'org' ? orgRows : KANA_KEY_ROWS;
  // Keep the window on screen when its height changes (a field with more key rows, a resized screen).
  useLayoutEffect(() => {
    const el = box.current;
    if (!open || !el) return;
    const x = Math.max(0, Math.min(window.innerWidth - el.offsetWidth, pos.x));
    const y = Math.max(0, Math.min(window.innerHeight - el.offsetHeight, pos.y));
    if (x !== pos.x || y !== pos.y) setPos({ x, y });
  }, [open, pos.x, pos.y, keyRows]);
  // Gathered once per search state; nothing is counted while the window is closed.
  const ok = useMemo(() => (open ? tagDeskKeyChecker(field, words, entries) : () => false), [open, field, words, entries]);

  const press = (key: string) => {
    if (!ok(key)) return;
    if (key === 'クリア') {
      onWords({ yomi: '', code: '', org: '' });
      setField('yomi');
    } else if (key === '⌫') onWords({ ...words, [field]: words[field].slice(0, -1) });
    else onWords({ ...words, [field]: field === 'yomi' ? pressViewerKey(words[field], key) : words[field] + key });
  };

  const onMove = (event: React.PointerEvent) => {
    const start = drag.current;
    const el = box.current;
    if (!start || !el) return;
    const x = Math.max(0, Math.min(window.innerWidth - el.offsetWidth, start.left + event.clientX - start.x));
    const y = Math.max(0, Math.min(window.innerHeight - el.offsetHeight, start.top + event.clientY - start.y));
    setPos({ x, y });
  };

  return (
    <div
      ref={box}
      role="dialog"
      aria-label="検索"
      hidden={!open}
      style={{ left: pos.x, top: pos.y, width: WIDTH }}
      className={`fixed z-50 ${open ? 'flex' : 'hidden'} max-h-screen flex-col gap-2.5 rounded-2xl border border-[#3a4b62] bg-[#0b1019] px-4 pb-4 shadow-[0_24px_60px_rgba(0,0,0,0.6)]`}
    >
      <div
        className="-mx-4 flex h-10 cursor-move touch-none select-none items-center border-b border-[#223043] px-4 text-sm font-bold text-[#8494a8]"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture?.(event.pointerId);
          drag.current = { x: event.clientX, y: event.clientY, left: pos.x, top: pos.y };
        }}
        onPointerMove={onMove}
        onPointerUp={() => { drag.current = null; }}
        onPointerCancel={() => { drag.current = null; }}
      >
        検索
      </div>
      <div className="flex gap-2">
        <div className="grid min-w-0 flex-1 grid-cols-3 gap-1.5">
          {tagDeskSearchFields.map(([id, label]) => {
            const on = id === field;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setField(id)}
                className={`grid h-16 grid-rows-[18px_26px] content-center gap-0.5 rounded-xl border-2 px-2.5 text-left ${on ? 'border-[#8b7bff] bg-[rgba(139,123,255,0.12)]' : 'border-[#2a3a50] bg-[#090d14]'}`}
              >
                <span className={`text-sm font-bold ${on ? 'text-[#c4baff]' : 'text-[#8494a8]'}`}>{label}</span>
                <b className="h-[26px] truncate text-[21px] leading-[26px] text-white">{words[id]}</b>
              </button>
            );
          })}
        </div>
        <button type="button" aria-label="クリア" disabled={!ok('クリア')} onClick={() => press('クリア')} className={`${sideClass} w-[92px] text-lg`}>クリア</button>
        <button type="button" aria-label="1文字消す" disabled={!ok('⌫')} onClick={() => press('⌫')} className={`${sideClass} w-[72px] text-2xl`}>⌫</button>
        <button type="button" aria-label="閉じる" onClick={onClose} className={`${sideClass} w-16 text-3xl`}>×</button>
      </div>
      <div className="grid min-h-0 grid-cols-10 gap-1.5 overflow-y-auto">
        {keyRows.flat().map((key, index) => {
          if (key === BLANK_KEY) return <button key={index} type="button" disabled className="invisible h-16" aria-hidden />;
          const fn = key === '゛' || key === '゜' || key === 'ー';
          return (
            <button
              key={index}
              type="button"
              disabled={!ok(key)}
              onClick={() => press(key)}
              className={`h-16 rounded-[10px] border border-[#2a3a50] bg-[#151d2a] font-extrabold text-white disabled:cursor-default disabled:border-[#141a24] disabled:bg-transparent disabled:text-[#3a4558] ${fn ? 'text-base text-[#c9d2e0]' : 'text-[26px]'}`}
            >
              {key}
            </button>
          );
        })}
      </div>
    </div>
  );
}
