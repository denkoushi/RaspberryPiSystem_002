import { useMemo, useState } from 'react';

import { haizenShelfName } from '../haizen/haizenShelfName';
import { normalizeMachineName } from '../productionSchedule/machineName';

import { alnumRows, kanaRows, matchesViewerSearch, normalizeViewerValue, pressViewerKey, viewerSearchFields } from './viewerSearch';

import type { ViewerSearchEntry, ViewerSearchField } from './viewerSearch';
import type { RegisteredShelfEntryDto } from '../../mobile-placement/registeredShelves/types';

const segClass = (on: boolean, on_class: string) => `h-12 px-4 text-lg font-extrabold ${on ? on_class : 'bg-inv-s2 text-inv-muted'}`;
/** Drawing every row would make each key press slow on the tablet; the count still shows all hits. */
const MAX_SHOWN_HITS = 100;
const smallKey = 'h-11 w-[52px] rounded-[10px] border border-inv-line2 bg-inv-s2 text-xl text-inv-muted';

type Props = {
  index: ViewerSearchEntry[];
  shelves: RegisteredShelfEntryDto[];
  initialDraft: string;
  initialField: ViewerSearchField;
  onPick: (draft: string, field: ViewerSearchField, shelfCode: string, rowId: string) => void;
  onClose: () => void;
};

export function ViewerSearchOverlay({ index, shelves, initialDraft, initialField, onPick, onClose }: Props) {
  const [draft, setDraft] = useState(initialDraft);
  const [field, setField] = useState<ViewerSearchField>(initialField);
  const [kana, setKana] = useState(true);
  const hits = useMemo(() => { const needle = normalizeViewerValue(draft); return index.filter(entry => matchesViewerSearch(entry, field, needle)); }, [index, field, draft]);
  const shelfNames = useMemo(() => new Map(shelves.map(shelf => [shelf.shelfCodeRaw, haizenShelfName(shelf)])), [shelves]);
  const keys = (kana ? kanaRows : alnumRows).join('').split('');
  return <div className="absolute inset-0 z-10 flex flex-col bg-[#050810]">
    <div className="min-h-0 flex-1 overflow-y-auto border-b border-inv-line">
      {hits.slice(0, MAX_SHOWN_HITS).map(({ row }) => {
        return <button key={row.id} type="button" onClick={() => onPick(draft, field, row.shelfCodeRaw, row.id)} className="grid w-full grid-cols-[minmax(0,1fr)_210px] items-center gap-3 border-0 border-b border-inv-line bg-transparent px-4 py-3 text-left text-inv-text">
          <span className="min-w-0"><span className="block truncate text-2xl font-black">{row.fhinmei || '—'}</span><span className="text-lg text-inv-muted">製番 <b className="font-mono text-inv-text">{row.fseiban || '—'}</b>{'\u3000'}{normalizeMachineName(row.machineName)}</span></span>
          <span className="text-right text-[22px] font-extrabold text-inv-amber">{shelfNames.get(row.shelfCodeRaw) ?? row.shelfCodeRaw}</span>
        </button>;
      })}
    </div>
    <div className="flex shrink-0 flex-col gap-2 bg-[#0b1019] px-3 pb-3.5 pt-2.5">
      <div className="flex items-center gap-2">
        <div className="flex h-14 min-w-0 flex-1 items-center gap-1.5 rounded-xl border-2 border-inv-violet bg-inv-bg pl-3.5 pr-1.5">
          <span className="min-w-0 flex-1 overflow-hidden whitespace-nowrap text-[26px] font-extrabold">{draft}</span>
          <button type="button" aria-label="1文字消す" className={smallKey} onClick={() => setDraft(value => value.slice(0, -1))}>⌫</button>
          <button type="button" aria-label="全部消す" className={smallKey} onClick={() => setDraft('')}>×</button>
        </div>
        <button type="button" className="h-14 rounded-xl border border-inv-line2 bg-inv-s2 px-[18px] text-xl font-extrabold text-inv-text" onClick={onClose}>やめる</button>
      </div>
      <div className="flex items-center gap-2">
        <div role="group" aria-label="探す項目" className="inline-flex overflow-hidden rounded-xl border border-inv-line2">
          {viewerSearchFields.map(([id, label]) => <button key={id} type="button" aria-pressed={field === id} className={segClass(field === id, 'bg-inv-violet text-[#140f33]')} onClick={() => setField(id)}>{label}</button>)}
        </div>
        <div role="group" aria-label="文字" className="inline-flex overflow-hidden rounded-xl border border-inv-line2">
          <button type="button" aria-pressed={kana} className={segClass(kana, 'bg-inv-text text-inv-bg')} onClick={() => setKana(true)}>かな</button>
          <button type="button" aria-pressed={!kana} className={segClass(!kana, 'bg-inv-text text-inv-bg')} onClick={() => setKana(false)}>英数</button>
        </div>
        <span className="flex-1" />
        <span className="text-lg tabular-nums text-inv-muted">{hits.length}件</span>
      </div>
      <div className="grid grid-cols-10 gap-1.5">
        {keys.map((key, position) => <button key={position} type="button" tabIndex={key === '\u3000' ? -1 : 0} onClick={() => setDraft(value => pressViewerKey(value, key))} className={`h-[60px] rounded-[10px] border border-inv-line2 bg-inv-s2 p-0 text-2xl font-extrabold text-inv-text ${key === '\u3000' ? 'invisible' : ''}`}>{key}</button>)}
      </div>
    </div>
  </div>;
}
