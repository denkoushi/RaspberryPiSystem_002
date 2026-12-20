import { useState } from 'react';

import { ASCENDING_DIGIT_KEYS } from '../../features/kiosk/KioskDigitTenkey';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';

type KioskKeyboardModalProps = {
  isOpen: boolean;
  value: string;
  onChange: (next: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
};

const NUMBER_KEYS = ASCENDING_DIGIT_KEYS;
const LETTER_ROWS = [
  ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'],
  ['K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T'],
  ['U', 'V', 'W', 'X', 'Y', 'Z']
];
const MAX_LENGTH = 100;

export function KioskKeyboardModal({
  isOpen,
  value,
  onChange,
  onCancel,
  onConfirm
}: KioskKeyboardModalProps) {
  const appendKey = (key: string) => {
    if (value.length >= MAX_LENGTH) return;
    onChange(`${value}${key}`.slice(0, MAX_LENGTH));
  };

  const handleBackspace = () => {
    if (value.length === 0) return;
    onChange(value.slice(0, -1));
  };

  const handleClear = () => {
    onChange('');
  };

  return (
    <Dialog isOpen={isOpen} onClose={onCancel} ariaLabel="キーボード入力" size="lg">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-bold text-slate-900">キーボード入力</h2>
        <button
          type="button"
          onClick={onCancel}
          aria-label="閉じる"
          title="閉じる"
          className="text-slate-500 hover:text-slate-700"
        >
          ✕
        </button>
      </div>

      <div className="mb-4 rounded-md border-2 border-slate-300 bg-white px-3 py-2 text-lg font-semibold text-slate-900">
        {value || ' '}
      </div>

      <div className="space-y-3">
        <div className="grid grid-cols-10 gap-2">
          {NUMBER_KEYS.map((key) => (
            <button
              key={key}
              type="button"
              className="rounded-md border border-slate-300 bg-white py-2 text-center text-base font-semibold text-slate-900 hover:bg-slate-100"
              onClick={() => appendKey(key)}
            >
              {key}
            </button>
          ))}
        </div>

        {LETTER_ROWS.map((row, index) => (
          <div key={`row-${index}`} className="grid grid-cols-10 gap-2">
            {row.map((key) => (
              <button
                key={key}
                type="button"
                className="rounded-md border border-slate-300 bg-white py-2 text-center text-base font-semibold text-slate-900 hover:bg-slate-100"
                onClick={() => appendKey(key)}
              >
                {key}
              </button>
            ))}
          </div>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <Button type="button" variant="secondary" onClick={handleBackspace}>
          Backspace
        </Button>
        <Button type="button" variant="secondary" onClick={handleClear}>
          Clear
        </Button>
        <div className="flex-1" />
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" variant="primary" onClick={onConfirm}>
          OK
        </Button>
      </div>
    </Dialog>
  );
}

// 下書きの値を自前で持ち、キーを押しても呼び出し元のページを描き直さない。開くたびに initialValue から始まる。
export function KioskKeyboardDraftModal({
  isOpen,
  initialValue,
  onCancel,
  onConfirm
}: {
  isOpen: boolean;
  initialValue: string;
  onCancel: () => void;
  onConfirm: (value: string) => void;
}) {
  const [draft, setDraft] = useState(initialValue);
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen);
    if (isOpen) setDraft(initialValue);
  }
  return (
    <KioskKeyboardModal
      isOpen={isOpen}
      value={draft}
      onChange={setDraft}
      onCancel={onCancel}
      onConfirm={() => onConfirm(draft)}
    />
  );
}
