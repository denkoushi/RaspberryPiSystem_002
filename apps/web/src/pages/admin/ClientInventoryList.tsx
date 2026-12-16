import type { ClientInventory } from '../../api/client';

const FIELDS: Array<[label: string, key: keyof ClientInventory]> = [
  ['本体', 'body'],
  ['CPU', 'cpu'],
  ['メモリ', 'memory'],
  ['ストレージ', 'storage'],
  ['種類', 'storageType'],
  ['容量', 'capacity']
];

/** 端末を選んだときの右の欄に、報告された本体とストレージの型番を出す。報告の無い端末には何も出さない */
export function ClientInventoryList({ inventory }: { inventory: ClientInventory | null | undefined }) {
  if (!inventory || FIELDS.every(([, key]) => !inventory[key])) return null;
  return (
    <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
      {FIELDS.map(([label, key]) => (
        <div key={key}>
          <dt className="text-xs font-semibold text-slate-700">{label}</dt>
          <dd className="break-words text-sm font-bold">{inventory[key] ?? '-'}</dd>
        </div>
      ))}
    </dl>
  );
}
