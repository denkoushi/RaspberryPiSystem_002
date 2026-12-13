/** Time of the content on screen; the date is added when it was not read today. */
function formatReadAt(readAt: number) {
  const date = new Date(readAt);
  const time = `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
  return date.toDateString() === new Date().toDateString() ? time : `${date.getMonth() + 1}/${date.getDate()} ${time}`;
}

export function HaizenConnectionNotice({ readAt, busy, onRetry }: { readAt?: number; busy: boolean; onRetry: () => void }) {
  return <div role="alert" className="mx-3.5 my-2 flex shrink-0 items-center gap-3 rounded-[14px] border border-[var(--hp-ng)] px-3.5 py-3">
    <span className="min-w-0 flex-1 text-[18px] font-bold text-[var(--hp-ng)]">つながりません{readAt ? ` ${formatReadAt(readAt)}` : ''}</span>
    <button type="button" disabled={busy} onClick={onRetry} className="min-h-11 shrink-0 rounded-xl bg-[var(--hp-slip)] px-4 text-[17px] font-bold text-[var(--hp-bg)] disabled:opacity-40">再読込</button>
  </div>;
}
