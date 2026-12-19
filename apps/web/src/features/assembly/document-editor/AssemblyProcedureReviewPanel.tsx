import { procedureDocumentReviewOutcomeSchema } from '@raspi-system/shared-types';
import { useLayoutEffect, useState, type RefObject } from 'react';

import { useAssemblyProcedureDocumentEditor } from './AssemblyProcedureDocumentEditorContext';
import { useFeedbackFontSize } from './AssemblyProcedureDocumentFeedbackPanel';

import type { useProcedureReview } from './useProcedureReview';
import type { ProcedureDocumentReviewItem as Item } from '@raspi-system/shared-types';

type Actions = ReturnType<typeof useProcedureReview>;
type Layer = RefObject<HTMLDivElement | null>;
const kinds = {
  REWRITE: ['直し', 'bg-[#5fc3e8]'], ADD: ['書き足し', 'bg-[#4fd08a]'],
  DECIDE: ['決めること', 'bg-[#f0a35e]'], QUESTION: ['質問', 'bg-[#b9a6ff]']
};
const outcomes = { ACCEPTED: '採用', DISMISSED: '外れ', USEFUL: '役に立った', DECIDED: '決定', HELD: '保留' };
const button = 'min-h-11 rounded-lg border border-[#3a4b5c] px-3 disabled:opacity-40';

function ReviewCard({ item, actions, selected, onQuote }: {
  item: Item; actions: Actions; selected: boolean; onQuote: () => void;
}) {
  const [input, setInput] = useState('');
  const [kind, color] = kinds[item.kind];
  const { disabled, record, change } = actions;
  const resend = actions.retry(item);
  const stale = item.kind !== 'QUESTION' && !item.outcome && !change(item);
  const decision = (outcomeText: string) => procedureDocumentReviewOutcomeSchema.safeParse({ outcome: 'DECIDED', outcomeText });
  const decide = (outcomeText: string) => {
    const result = decision(outcomeText);
    if (result.success) void record(item, result.data);
  };
  return <article className={`rounded-[10px] border bg-[#1b2733] p-3 ${selected ? 'border-[#5fc3e8]' : 'border-[#2c3a48]'} ${item.outcome ? 'opacity-60' : ''}`}>
    <div className="mb-1.5 flex flex-wrap items-center gap-2 text-[0.88em]">
      <span className={`rounded-full px-2 py-0.5 font-bold text-[#0b1520] ${color}`}>{kind}</span>
      <button type="button" aria-pressed={selected} onClick={onQuote} title={item.anchor}
        className="min-h-8 max-w-full truncate text-left text-[#9fadb9]">「{item.anchor}」</button>
      {stale && <span className="text-[#f0a35e]">採用不可</span>}
      {item.outcome && <span className="ml-auto text-[#4fd08a]">{outcomes[item.outcome]}</span>}
    </div>
    <p className="whitespace-pre-wrap leading-relaxed">{item.note}</p>
    {resend ? (
      <button type="button" className={`${button} mt-2`} disabled={disabled} onClick={resend}>記録を再送</button>
    ) : item.outcome ? <>
      {item.outcomeText && <p className="mt-1 whitespace-pre-wrap text-[#8fe0b0]">{item.outcomeText}</p>}
      <button type="button" className={`${button} mt-2`} disabled={disabled} onClick={() => void record(item, { outcome: null })}>取り消す</button>
    </> : item.kind === 'DECIDE' ? <div className="mt-2 grid gap-1.5">
      {item.options.map((option, index) => <button key={index} type="button" className={`${button} bg-[#202e3b] py-1 text-left`}
        disabled={disabled || stale || !decision(option).success || !change(item, option)} onClick={() => void decide(option)}>{option}</button>)}
      <div className="flex flex-wrap gap-1.5">
        <input maxLength={500} aria-label="自由記入" placeholder="自由記入" className="min-h-11 min-w-0 flex-1 basis-24 rounded-lg border border-[#3a4b5c] bg-[#202e3b] px-2"
          disabled={disabled || stale} value={input} onChange={event => setInput(event.target.value)} />
        <button type="button" className={button} disabled={disabled || !decision(input.trim()).success || !change(item, input.trim())} onClick={() => void decide(input.trim())}>決定</button>
        <button type="button" className={button} disabled={disabled} onClick={() => void record(item, { outcome: 'HELD' })}>保留</button>
      </div>
    </div> : <>
      {item.before && <p className="mt-2 whitespace-pre-wrap text-[#ff9b9b] line-through">{item.before}</p>}
      {item.after && <p className="mt-1.5 whitespace-pre-wrap rounded-md bg-[#12261c] p-2 text-[#8fe0b0]">{item.after}</p>}
      <div className="mt-2.5 flex flex-wrap gap-2">
        {item.kind === 'QUESTION'
          ? <button type="button" className={`${button} text-[#4fd08a]`} disabled={disabled} onClick={() => void record(item, { outcome: 'USEFUL' })}>役に立った</button>
          : <button type="button" className={`${button} bg-[#4fd08a] font-bold text-[#0b1520]`} disabled={disabled || stale} onClick={() => void record(item, { outcome: 'ACCEPTED' })}>採用</button>}
        <button type="button" className={`${button} text-[#9fadb9]`} disabled={disabled} onClick={() => void record(item, { outcome: 'DISMISSED' })}>外れ</button>
      </div>
    </>}
  </article>;
}

function highlightQuote(layer: HTMLDivElement | null, item: Item) {
  const overlay = Array.from(layer?.querySelectorAll<HTMLElement>('[data-overlay-id]') ?? [])
    .find(node => node.dataset.overlayId === item.elementId);
  const text = overlay?.querySelector('span')?.firstChild;
  if (!(text instanceof Text)) return;
  const start = text.data.indexOf(item.anchor);
  if (start < 0) return;
  const range = new Range();
  range.setStart(text, start);
  range.setEnd(text, start + item.anchor.length);
  if (globalThis.CSS?.highlights && typeof Highlight !== 'undefined') {
    CSS.highlights.set('procedure-review', new Highlight(range));
    return () => { CSS.highlights.delete('procedure-review'); };
  }
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return () => {
    if (selection?.rangeCount && selection.getRangeAt(0) === range) selection.removeAllRanges();
  };
}

export function AssemblyProcedureReviewPanel({ actions, layerRef }: { actions: Actions; layerRef: Layer }) {
  const editor = useAssemblyProcedureDocumentEditor();
  const elements = editor.pagePreviewElements ?? editor.elements;
  const blanks = elements.reduce((sum, field) => sum + (field.kind === 'TEXT' ? field.text.match(/(?:［|\[)要記入/g)?.length ?? 0 : 0), 0);
  const { fontSize, controls } = useFeedbackFontSize();
  const [selectedId, setSelectedId] = useState<string>();
  const { review, elementId, run, running, disabled } = actions;
  const selected = review?.items.find(item => item.id === selectedId);
  useLayoutEffect(() => {
    if (selected) return highlightQuote(layerRef.current, selected);
  }, [layerRef, selected, elements]);
  return <section aria-label="添削" className="flex min-h-0 flex-1 flex-col bg-[#16202a] text-[#e6edf3]">
    <style>{'::highlight(procedure-review) { background-color: #ffd34d; color: #111; }'}</style>
    <div className="flex flex-wrap items-center gap-2 border-b border-[#2c3a48] px-4 py-3">
      <span className="text-sm text-[#f0a35e]">［要記入］{blanks}</span>
      {controls}
      <button type="button" className={`${button} ml-auto !border-[#5fc3e8] text-sm text-[#5fc3e8]`} disabled={disabled} onClick={() => void run()}>
        {elementId ? 'この欄を添削' : 'このページを添削'}
      </button>
    </div>
    {running && <p role="status" className="border-b border-[#2c3a48] px-4 py-2 text-sm text-[#9fadb9]">読み直しています。</p>}
    <div key={review?.id} className="min-h-0 flex-1 space-y-2.5 overflow-y-auto break-words px-4 py-3" style={{ fontSize }}>
      {review?.items.map(item => <ReviewCard key={item.id} item={item} actions={actions} selected={item === selected} onQuote={() => setSelectedId(item.id)} />)}
    </div>
  </section>;
}
