import { invKey } from '../../kiosk/inventory/inventoryUi';

const keys = ['7', '8', '9', '⌫', '4', '5', '6', 'C', '1', '2', '3', '−', '0', '.', '±', '次へ'] as const;
export type TabletInspectionDrawingKey = typeof keys[number];

export function TabletInspectionDrawingTenkey({ onKey, disabled, nextDisabled, landscape }: {
  onKey: (key: TabletInspectionDrawingKey) => void;
  disabled: boolean;
  nextDisabled: boolean;
  landscape: boolean;
}) {
  return (
    <div className="grid w-full max-w-[280px] grid-cols-4 gap-2" role="group" aria-label="数字キー">
      {keys.map((key) => (
        <button type="button" key={key} disabled={key === '次へ' ? nextDisabled : disabled}
          // 数字は触れた瞬間に入れる(「次へ」は確定なので離したとき)。キーボードや読み上げは click(detail 0)で受ける。
          onPointerDown={(event) => { if (key !== '次へ' && !disabled && !event.button) onKey(key); }}
          onClick={(event) => { if (key === '次へ' || event.detail === 0) onKey(key); }}
          className={`${invKey} ${landscape ? '!h-14' : ''} ${key === '次へ' ? '!border-cyan-400 !bg-cyan-700 !text-[17px] text-white' : ''}`}>
          {key}
        </button>
      ))}
    </div>
  );
}
