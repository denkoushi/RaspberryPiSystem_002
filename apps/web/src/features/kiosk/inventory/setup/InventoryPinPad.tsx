import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { getApiErrorMessage } from '../../../../api/errors';
import { useVerifyKioskDueManagementAccessPassword } from '../../../../api/hooks';
import { ASCENDING_DIGIT_KEYS, KioskDigitTenkey } from '../../KioskDigitTenkey';
import { LockIcon } from '../InventoryIcons';
import { invButtonGhost, invError, invKey, invKeyUtil, invPanel, invSurface } from '../inventoryUi';

const PIN_LENGTH = 4;

/** On-screen 4-digit unlock for inventory setup; the verified PIN is handed to the setup screen. */
export function InventoryPinPad({ onUnlocked, onCancel }: { onUnlocked: (password: string) => void; onCancel?: () => void }) {
  const verify = useVerifyKioskDueManagementAccessPassword();
  return <KioskOperationPinPad variant="inventory" onUnlocked={onUnlocked} onCancel={onCancel}
    verifyPassword={async (password) => (await verify.mutateAsync({ password })).success ? password : null} />;
}

export function KioskOperationPinPad({ variant, onUnlocked, onCancel, verifyPassword }: {
  variant: 'inventory' | 'signage';
  onUnlocked: (value: string) => void;
  onCancel?: () => void;
  verifyPassword: (password: string) => Promise<string | null>;
}) {
  const inventory = variant === 'inventory';
  const title = inventory ? '在庫の準備' : 'サイネージ';
  const [pending, setPending] = useState(false);
  const [digits, setDigits] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(null), 4000);
    return () => window.clearTimeout(timer);
  }, [message]);

  const submit = async (password: string) => {
    setPending(true);
    try {
      const result = await verifyPassword(password);
      if (!result) {
        setMessage('パスワードが違います');
        setDigits('');
        return;
      }
      onUnlocked(result);
    } catch (error) {
      const fallback = '確認できませんでした。ネットワークを確認してください';
      setMessage(inventory ? fallback : getApiErrorMessage(error, fallback));
      setDigits('');
    } finally {
      setPending(false);
    }
  };

  const change = (next: string) => {
    if (pending) return;
    const value = next.slice(0, PIN_LENGTH);
    setDigits(value);
    if (value.length === PIN_LENGTH) void submit(value);
  };

  return (
    <div className={`${invSurface} items-center justify-center overflow-y-auto`}>
      <section className={`${invPanel} flex w-full max-w-[460px] flex-col gap-5 p-8`} aria-label={`${title}を開く`}>
        <div className="text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-inv-s2 text-inv-cyan"><LockIcon size={26} /></div>
          <h1 className="text-[22px] font-black">{title}</h1>
          {inventory && <p className="mt-1 text-[13px] text-inv-faint">4桁のパスワード</p>}
        </div>
        <div className="flex h-7 items-center justify-center gap-[18px]" aria-label={`${digits.length}桁入力済み`}>
          {Array.from({ length: PIN_LENGTH }, (_, index) => (
            <span key={index} className={index < digits.length ? 'h-[18px] w-[18px] rounded-full bg-inv-cyan' : 'h-[18px] w-[18px] rounded-full border-2 border-inv-line2'} />
          ))}
        </div>
        <div className="h-12 overflow-hidden">{message ? <p className={`line-clamp-2 rounded-xl border px-3 py-1 text-center text-sm leading-4 ${invError}`} role="alert">{message}</p> : null}</div>
        <KioskDigitTenkey
          value={digits}
          onChange={change}
          maxLength={PIN_LENGTH}
          ariaLabel="パスワードのテンキー"
          className="grid grid-cols-3 gap-2.5 [&>button:nth-child(10)]:col-start-2"
          keyClassName={`${invKey} h-[76px] text-[30px]`}
          resetClassName={`${invKeyUtil} h-[76px]`}
          disabled={pending}
          digits={inventory ? undefined : ASCENDING_DIGIT_KEYS}
          showReset={inventory}
          showBackspace={!inventory}
          backspaceLabel="消す"
        />
        {pending ? <p className="text-center text-inv-muted">確認中…</p> : null}
        <>{onCancel ? <button type="button" className={invButtonGhost} onClick={onCancel}>やめる</button> : <Link to="/kiosk/inventory" className={invButtonGhost}>やめる</Link>}</>
      </section>
    </div>
  );
}
