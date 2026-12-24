import { Button } from '../../../components/ui/Button';
import { Dialog } from '../../../components/ui/Dialog';

type TabletLeaveDialogProps = {
  destination: string;
  saveable: boolean;
  discardsValues: boolean;
  saving: boolean;
  onCancel: () => void;
  onDiscard: () => void;
  onSave: () => void;
};

const buttonClass = 'min-h-11 flex-auto whitespace-nowrap !px-3';

export function TabletLeaveDialog({ destination, saveable, discardsValues, saving, onCancel, onDiscard, onSave }: TabletLeaveDialogProps) {
  return (
    <Dialog isOpen onClose={saving ? () => undefined : onCancel} size="md"
      title={saveable ? '入力を保存していません' : '保存していない入力があります'}>
      <div className="mt-4 flex gap-2">
        <Button type="button" variant="ghost" disabled={saving} onClick={onCancel}
          className={`${buttonClass} !text-slate-700 hover:!text-slate-900`}>戻る</Button>
        <Button type="button" variant="ghost" disabled={saving} onClick={onDiscard}
          className={`${buttonClass} ${discardsValues ? '!bg-red-600 !text-white hover:!bg-red-700' : '!text-slate-700 hover:!text-slate-900'}`}>
          保存せずに{destination}
        </Button>
        {saveable && <Button type="button" disabled={saving} onClick={onSave} className={buttonClass}>保存して{destination}</Button>}
      </div>
    </Dialog>
  );
}
