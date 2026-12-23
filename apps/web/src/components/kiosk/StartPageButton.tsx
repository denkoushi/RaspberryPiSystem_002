import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { KioskHomeIcon } from './KioskHomeIcon';

type Props<T> = {
  /** 今の画面。null は開始ページにできない画面。 */
  current: T | null;
  isInitial: boolean;
  /** 保存してある値(元に戻すときに書き戻す)。 */
  saved: T | null;
  /** 保存して、起動時に開く画面の名前を返す。失敗は例外。 */
  save: (value: T | null) => Promise<string>;
  pending?: boolean;
  blockedMessage?: string;
  /** 知らせの下端。省くと親の header の高さに合わせる。 */
  noticeBottom?: number;
  className?: string;
};
type Notice<T> = { message: string; undo?: { value: T | null }; duration: number };

export function StartPageButton<T>({ current, isInitial, saved, save, pending, blockedMessage = '', noticeBottom, className = 'h-11 w-11' }: Props<T>) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const savingRef = useRef(false);
  const [notice, setNotice] = useState<Notice<T> | null>(null);
  const [dockHeight, setDockHeight] = useState(122);
  const label = current === null ? blockedMessage : isInitial ? 'この画面が開始ページです' : 'この画面を開始ページにする';

  useEffect(() => {
    const dock = noticeBottom === undefined ? buttonRef.current?.closest('header') : null;
    if (!dock) return;
    const measure = () => setDockHeight(dock.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    return () => observer.disconnect();
  }, [noticeBottom]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), notice.duration);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const run = async (value: T | null, undo = false) => {
    if (savingRef.current) return;
    savingRef.current = true;
    try {
      const previous = saved;
      const openedLabel = await save(value);
      setNotice(undo
        ? { message: '開始ページを元に戻しました', duration: 3000 }
        : { message: `起動時に「${openedLabel}」を開きます`, undo: { value: previous }, duration: 6000 });
    } catch {
      setNotice({ message: '開始ページを保存できませんでした', duration: 3000 });
    } finally {
      savingRef.current = false;
    }
  };

  const handleClick = () => {
    if (current === null || isInitial) {
      setNotice({ message: label, duration: 3000 });
      return;
    }
    void run(current);
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={handleClick}
        disabled={pending}
        aria-label={label}
        title={label}
        aria-pressed={isInitial}
        className={`inline-flex ${className} shrink-0 items-center justify-center rounded-lg border hover:bg-inv-s2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-inv-cyan ${current === null ? 'border-inv-line text-inv-faint' : isInitial ? 'border-inv-cyan text-inv-cyan' : 'border-inv-line2 text-inv-text'}`}
      >
        <KioskHomeIcon filled={isInitial} />
      </button>
      {notice && createPortal(
        <div role="status" className="fixed right-5 z-50 flex max-w-[calc(100vw-40px)] items-center gap-4 rounded-xl border border-inv-line2 bg-inv-s3 px-5 py-3 text-lg font-semibold text-inv-text shadow-lg" style={{ bottom: noticeBottom ?? dockHeight + 16 }}>
          <span>{notice.message}</span>
          {notice.undo && <button type="button" disabled={pending} className="h-11 shrink-0 rounded-lg border border-inv-line2 px-4 text-inv-cyan hover:bg-inv-s2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-inv-cyan" onClick={() => void run(notice.undo!.value, true)}>元に戻す</button>}
        </div>, document.body
      )}
    </>
  );
}
