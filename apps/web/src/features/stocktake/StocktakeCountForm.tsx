import { hp } from '../mobile-placement/ui/haizenPhoneTokens';

export function StocktakeCountForm({ draft, onChange, onSave, busy, error, tablet = false }: {
  draft: string;
  onChange: (draft: string) => void;
  onSave: (count: number | null) => void;
  busy: boolean;
  error?: string;
  tablet?: boolean;
}) {
  return <form className={tablet ? 'flex flex-col gap-[18px]' : 'flex flex-col gap-2.5'} onSubmit={event => {
    event.preventDefault();
    onSave(draft === '' ? null : Number(draft));
  }}>
    <h2 className={tablet ? 'text-[38px] font-black' : 'text-[17px] font-black'}>個数</h2>
    <input type="number" inputMode="numeric" min="0" max="99999" step="1" aria-label="個数"
      className={tablet ? 'h-20 rounded-[14px] border-2 border-inv-line2 bg-inv-bg px-[18px] font-mono text-[32px] font-bold'
        : 'h-[72px] rounded-[14px] border-2 border-[#fb923c] bg-[var(--hp-bg)] text-center font-mono text-4xl font-black text-[#fb923c]'}
      value={draft} onChange={event => onChange(event.target.value)} onFocus={event => event.target.select()} />
    {error && <p role="alert" className={tablet ? 'text-inv-text' : 'text-[var(--hp-ng)]'}>{error}</p>}
    <button type="submit" disabled={busy} className={tablet
      ? 'h-20 self-end rounded-2xl border-2 border-inv-line2 bg-inv-s2 px-9 text-[30px] font-black disabled:opacity-50'
      : hp.bottomPrimary + ' gap-2 bg-[var(--hp-ink)] !flex-none self-end px-6'}>保存</button>
  </form>;
}
