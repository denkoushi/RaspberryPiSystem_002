import { hiraganaToKatakana } from '@raspi-system/part-search-core';
import { stocktakeHasPart, stocktakePartKey, type StocktakePart, type StocktakeTargetDto } from '@raspi-system/slip-match-core';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';

import { stocktakeAllPartsQuery, stocktakePartsQuery } from '../../../api/domains/stocktake';
import { HaizenIcon } from '../../mobile-placement/haizen/HaizenIcon';
import { haizenShelfName } from '../haizen/haizenShelfName';
import { normalizeFullMachineName, normalizeMachineName } from '../productionSchedule/machineName';

import { alnumRows, dakuten, handakuten, kanaRows, nextViewerChars, normalizeViewerValue, pressViewerKey, viewerShelfKeyRows } from './viewerSearch';
import { MAX_SHOWN_HITS, ViewerSearchKeyboard } from './ViewerSearchOverlay';

import type { HaizenOverviewRow } from '../../../api/domains/mobile-placement';
import type { RegisteredShelfEntryDto } from '../../mobile-placement/registeredShelves/types';

const overlay = 'absolute inset-0 z-10 flex flex-col bg-[#050810]';
const results = 'min-h-0 flex-1 overflow-y-auto border-b border-inv-line';
const row = 'grid min-h-[76px] w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3.5 border-b border-inv-line px-5 py-4 text-left';
const keyboard = 'flex shrink-0 flex-col gap-2.5 bg-[#0b1019] px-3.5 pb-4 pt-3';
const key = 'grid h-[76px] shrink-0 place-items-center rounded-[14px] border-2 border-inv-line2 bg-inv-s2 font-black';

function ClosePicker({ onClose }: { onClose: () => void }) {
  return <button type="button" aria-label="やめる" className={key + ' w-[76px] text-[38px]'} onClick={onClose}>×</button>;
}

export function StocktakeShelfPicker({ shelves, current, onPick, onClose }: {
  shelves: RegisteredShelfEntryDto[]; current: string | null; onPick: (code: string) => void; onClose: () => void;
}) {
  const [word, setWord] = useState('');
  const index = useMemo(() => shelves.map(shelf => ({ shelf, value: normalizeViewerValue(haizenShelfName(shelf)) })), [shelves]);
  const keys = useMemo(() => viewerShelfKeyRows(shelves).flat(), [shelves]);
  const needle = normalizeViewerValue(word);
  const hits = index.filter(entry => entry.value.includes(needle));
  const next = nextViewerChars(hits.map(entry => entry.value), needle);

  return <div role="region" aria-label="棚を選ぶ" className={overlay}>
    <div className={results}>
      {hits.map(({ shelf }) => <button key={shelf.shelfCodeRaw} type="button" onClick={() => onPick(shelf.shelfCodeRaw)}
        aria-pressed={shelf.shelfCodeRaw === current} className={row + ' aria-pressed:bg-inv-s2'}>
        <span className="truncate text-[28px] font-bold text-inv-muted">{normalizeMachineName(shelf.machineName)}</span>
        <span className="max-w-[450px] truncate text-[40px] font-black text-inv-amber">{haizenShelfName(shelf)}</span>
      </button>)}
    </div>
    <div className={keyboard}>
      <div className="flex items-center gap-2.5">
        <div className="flex h-[76px] min-w-0 flex-1 flex-col justify-center rounded-[14px] border-2 border-inv-line2 bg-inv-s2 px-4">
          <span className={word ? 'text-lg font-bold text-inv-muted' : 'text-[26px] font-bold text-inv-muted'}>棚</span>
          {word && <b className="truncate text-[36px] leading-none">{word}</b>}
        </div>
        <ClosePicker onClose={onClose} />
      </div>
      <ViewerSearchKeyboard keys={keys} large isEnabled={key => key === 'クリア' || key === '⌫' ? word !== '' : next.has(key)}
        onKey={key => setWord(current => key === 'クリア' ? '' : key === '⌫' ? current.slice(0, -1) : current + key)} />
    </div>
  </div>;
}

const fields = [['all', 'すべて'], ['machine', '機種名'], ['name', '品名'], ['seiban', '製番'], ['hinban', '品番']] as const;
type Field = typeof fields[number][0];
const emptyWords: Record<Field, string> = { all: '', machine: '', name: '', seiban: '', hinban: '' };
const stocktakePartsSearchLimit = 30;

function indexPart(part: StocktakePart) {
  const machine = normalizeViewerValue(normalizeFullMachineName(part.machineName));
  const name = normalizeViewerValue(part.partName ?? '');
  const seiban = normalizeViewerValue(part.fseiban);
  const hinban = normalizeViewerValue(part.fhincd);
  return { part, machine, name, seiban, hinban, all: [machine, name, seiban, hinban].join('\n') };
}

// A stable combine keeps the results array the same between renders, so the memos below hold.
const keepResults = <T,>(results: T) => results;

// The full part list stays in the query cache, so reopening the picker reuses its normalized entries.
const indexedParts = new WeakMap<StocktakePart, ReturnType<typeof indexPart>>();
function indexPartOnce(part: StocktakePart) {
  let entry = indexedParts.get(part);
  if (!entry) indexedParts.set(part, entry = indexPart(part));
  return entry;
}

export function StocktakePartPicker({ placements, targets, onPick, onScan, onClose }: {
  placements: HaizenOverviewRow[]; targets: StocktakeTargetDto[];
  onPick: (part: StocktakePart) => void; onScan: () => void; onClose: () => void;
}) {
  const [words, setWords] = useState(emptyWords);
  const [active, setActive] = useState<Field>('all');
  const [kana, setKana] = useState(true);
  const all = useQuery(stocktakeAllPartsQuery);
  const allParts = all.data;
  const index = useMemo(() => {
    const parts = new Map<string, StocktakePart>();
    for (const placement of placements) {
      const key = stocktakePartKey(placement);
      if (key && !parts.has(key) && stocktakeHasPart(placement)) {
        const { fseiban, fhincd, fhinmei, machineName } = placement;
        parts.set(key, { fseiban, fhincd, partName: fhinmei, machineName });
      }
    }
    for (const target of targets) {
      const key = stocktakePartKey(target);
      if (key && !parts.has(key) && stocktakeHasPart(target)) parts.set(key, target);
    }
    for (const part of allParts ?? []) {
      const key = stocktakePartKey(part);
      if (key && !parts.has(key)) parts.set(key, part);
    }
    return [...parts.values()].map(indexPartOnce);
  }, [placements, targets, allParts]);
  const word = words[active];
  const search = active === 'machine' ? '' : word || words.all || words.name || words.seiban || words.hinban;
  // The API matches literal substrings, so kana keys need both spellings.
  const queries = search && !allParts ? [...new Set([search, hiraganaToKatakana(search)])].map(stocktakePartsQuery) : [];
  const matches = useQueries({ queries, combine: keepResults });
  const canSearchMore = !allParts && active !== 'machine' && (!word || matches.some(result =>
    !result.isSuccess || result.isFetching || result.data.length >= stocktakePartsSearchLimit));
  const needle = normalizeViewerValue(word);
  const otherFields = useMemo(() => fields.filter(([field]) => field !== active).map(([field]) => [field, normalizeViewerValue(words[field])] as const), [active, words]);
  const matchesOtherFields = useCallback((entry: ReturnType<typeof indexPart>) => otherFields.every(([field, value]) => entry[field].includes(value)), [otherFields]);
  const candidates = useMemo(() => index.filter(matchesOtherFields), [index, matchesOtherFields]);
  const serverIndex = useMemo(() => matches.flatMap(result => result.data ?? []).map(indexPart), [matches]);
  const serverCandidates = useMemo(() => serverIndex.filter(matchesOtherFields), [serverIndex, matchesOtherFields]);
  const shown = useMemo(() => {
    const hits = candidates.filter(entry => entry[active].includes(needle));
    const list = hits.slice(0, MAX_SHOWN_HITS);
    const seen = new Set(hits.map(({ part }) => stocktakePartKey(part)));
    for (const entry of serverCandidates) {
      const key = stocktakePartKey(entry.part);
      if (!key || seen.has(key) || !entry[active].includes(needle)) continue;
      list.push(entry);
      seen.add(key);
    }
    return list;
  }, [candidates, serverCandidates, active, needle]);
  const values = useMemo(() => [...candidates, ...serverCandidates].map(entry => entry[active]), [candidates, serverCandidates, active]);
  const next = useMemo(() => nextViewerChars(values, needle), [values, needle]);
  const last = word.slice(-1);
  const beforeLast = useMemo(() => last ? nextViewerChars(values, normalizeViewerValue(word.slice(0, -1))) : next, [values, word, last, next]);

  function isEnabled(key: string) {
    if (key === 'クリア') return fields.some(([field]) => words[field]);
    if (key === '⌫') return word !== '';
    // Changing the last kana can match parts outside the current search results.
    if (key === '゛') return !!dakuten[last] && (active !== 'machine' || beforeLast.has(dakuten[last]));
    if (key === '゜') return !!handakuten[last] && (active !== 'machine' || beforeLast.has(handakuten[last]));
    if (key === '-') return active !== 'machine' || word !== '';
    if (canSearchMore || (key === 'ー' && active !== 'machine')) return true;
    return next.has(normalizeViewerValue(key)[0]) || next.has(dakuten[key]) || next.has(handakuten[key]);
  }

  function press(key: string) {
    if (key === 'クリア') { setWords(emptyWords); setActive('all'); return; }
    setWords(current => ({ ...current, [active]: key === '⌫' ? current[active].slice(0, -1) : pressViewerKey(current[active], key) }));
  }

  return <div role="region" aria-label="部品を決める" className={overlay}>
    <div className={results}>
      {shown.map(({ part }) => <button key={stocktakePartKey(part)} type="button" className={row} onClick={() => onPick(part)}>
        <span className="min-w-0">
          <b className="block truncate text-[30px] font-black">{part.partName ?? part.fhincd}</b>
          <span className="block truncate text-[22px] text-inv-muted">製番 <b className="font-mono text-inv-text">{part.fseiban}</b>{'　'}{normalizeMachineName(part.machineName)}</span>
        </span>
        <span className="max-w-[320px] truncate font-mono text-[26px] font-extrabold">{part.fhincd}</span>
      </button>)}
    </div>
    <div className={keyboard}>
      <div className="flex items-center gap-2.5">
        <div role="group" aria-label="探す項目" className="grid min-w-0 flex-1 grid-cols-5 gap-2">
          {fields.map(([field, label]) => <button key={field} type="button" aria-pressed={active === field} onClick={() => setActive(field)}
            className="flex h-[76px] min-w-0 flex-col justify-center overflow-hidden rounded-[14px] border-2 border-inv-line2 bg-inv-bg px-2.5 text-left aria-pressed:bg-inv-s3">
            <span className={words[field] ? 'text-[15px] font-bold text-inv-muted' : 'whitespace-nowrap text-[22px] font-extrabold text-inv-muted'}>{label}</span>
            {words[field] && <b className="truncate text-2xl leading-tight">{words[field]}</b>}
          </button>)}
        </div>
        <button type="button" className={key + ' w-[84px] text-2xl'} onClick={() => setKana(value => !value)}>{kana ? '英数' : 'かな'}</button>
        <button type="button" aria-label="票を読む" className={key + ' w-[76px]'} onClick={onScan}><HaizenIcon name="scan" className="size-10" /></button>
        <ClosePicker onClose={onClose} />
      </div>
      <ViewerSearchKeyboard keys={(kana ? kanaRows : alnumRows).flat()} large isEnabled={isEnabled} onKey={press} />
    </div>
  </div>;
}
