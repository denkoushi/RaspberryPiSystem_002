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
        <button type="button" key={key} onClick={() => onKey(key)} disabled={key === '次へ' ? nextDisabled : disabled}
          className={`${invKey} ${landscape ? '!h-14' : ''} ${key === '次へ' ? '!border-cyan-400 !bg-cyan-700 !text-[17px] text-white' : ''}`}>
          {key}
        </button>
      ))}
    </div>
  );
}
