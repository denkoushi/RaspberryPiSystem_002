import { useLayoutEffect, useRef } from 'react';

import { Button } from '../../../components/ui/Button';
import { useLocalStorage } from '../../../hooks/useLocalStorage';

import { isFeedbackItemVisible } from './procedureFeedbackPages';

import type { ProcedureDocumentFeedback, ProcedureDocumentFeedbackSection, ProcedureDocumentFeedbackVerdict } from '@raspi-system/shared-types';

const sections = [
  ['questions', '素朴な質問'],
  ['missing', '足りないかも'],
  ['unclear', '分かりにくいかも'],
  ['ideas', 'こうしたらいいかも'],
] as const;

const feedbackDate = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric' });

const feedbackFontSizes = [12, 14, 16, 18, 20, 24, 28];
const defaultFontSize = 14;

function fontSizeIndexOf(size: number) {
  const index = feedbackFontSizes.indexOf(size);
  return index >= 0 ? index : feedbackFontSizes.indexOf(defaultFontSize);
}

function ThumbIcon({ down }: { down?: boolean }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" className={`h-full w-full fill-current ${down ? 'rotate-180' : ''}`}>
    <path d="M1 21h4V9H1v12zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.59 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z" />
  </svg>;
}

const ratingButtons = [
  ['useful', '役に立った', 'text-[#4fd08a]', false],
  ['miss', '外れ', 'text-[#ff7b7b]', true],
] as const;

export function useFeedbackFontSize() {
  const [storedFontSize, setStoredFontSize] = useLocalStorage<number>('assembly-document-feedback-font-size', defaultFontSize);
  const fontSizeIndex = fontSizeIndexOf(storedFontSize);
  const changeFontSize = (step: number) => {
    setStoredFontSize(current => feedbackFontSizes[Math.min(feedbackFontSizes.length - 1, Math.max(0, fontSizeIndexOf(current) + step))]);
  };
  return { fontSize: feedbackFontSizes[fontSizeIndex], controls: (
      <div className="flex shrink-0 gap-1">
        <Button type="button" variant="ghostOnDark" aria-label="文字を小さく" className="min-h-11 min-w-11 !px-0 text-lg" disabled={fontSizeIndex === 0} onClick={() => changeFontSize(-1)}>−</Button>
        <Button type="button" variant="ghostOnDark" aria-label="文字を大きく" className="min-h-11 min-w-11 !px-0 text-lg" disabled={fontSizeIndex === feedbackFontSizes.length - 1} onClick={() => changeFontSize(1)}>＋</Button>
      </div>
  ) };
}

export function AssemblyProcedureDocumentFeedbackPanel({ feedback, visiblePages, pageCount, onRate, ratingDisabled }: {
  feedback: ProcedureDocumentFeedback;
  visiblePages: readonly number[];
  pageCount: number;
  onRate: (section: ProcedureDocumentFeedbackSection, itemIndex: number, verdict: ProcedureDocumentFeedbackVerdict | null) => void;
  ratingDisabled: boolean;
}) {
  const { fontSize, controls } = useFeedbackFontSize();
  const panelRef = useRef<HTMLElement>(null);
  const visiblePagesKey = visiblePages.join();
  useLayoutEffect(() => {
    if (panelRef.current) panelRef.current.scrollTop = 0;
  }, [visiblePagesKey]);
  const visibleSections = sections.map(([key, heading]) => ({
    key,
    heading,
    // 評価は元の配列の番号に結び付くので、絞り込んでも番号を持ち回る。
    items: feedback[key].map((item, index) => ({ item, index })).filter(({ item }) => isFeedbackItemVisible(item, visiblePages, pageCount)),
  })).filter(({ items }) => items.length > 0);
  return <section ref={panelRef} aria-label="読んだ感想" className="min-h-0 flex-1 overflow-y-auto break-words p-4">
    <div className="flex items-center justify-between gap-2">
      <p className="text-xs text-[#9fadb9]">第{feedback.revisionNumber}版 <time dateTime={feedback.createdAt}>{feedbackDate.format(new Date(feedback.createdAt))}</time></p>
      {controls}
    </div>
    <div data-feedback-body className="mt-3 space-y-4" style={{ fontSize }}>
      {visibleSections.map(({ key, heading, items }) => <div key={key}>
        <h2 className="mb-1 font-bold text-[#5fc3e8]">{heading}</h2>
        <ul className="list-disc space-y-1 pl-5">
          {items.map(({ item, index }) => {
            const current = feedback.ratings.find(rating => rating.section === key && rating.itemIndex === index)?.verdict;
            return <li key={index}>
              {item}
              <span className="ml-[0.4em] whitespace-nowrap">
                {ratingButtons.map(([verdict, label, activeClass, down]) => <button key={verdict} type="button" aria-label={label} aria-pressed={current === verdict}
                  disabled={ratingDisabled} onClick={() => onRate(key, index, current === verdict ? null : verdict)}
                  className={`relative inline-block h-[1em] w-[1em] align-[-0.15em] after:absolute after:-inset-[0.25em] after:content-[''] disabled:opacity-50 ${down ? 'ml-[0.5em]' : ''} ${current === verdict ? activeClass : 'text-[#9fadb9]'}`}>
                  <ThumbIcon down={down} />
                </button>)}
              </span>
            </li>;
          })}
        </ul>
      </div>)}
    </div>
  </section>;
}
