import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';

import { parseQuantityInput, resultKey, type MeasurementSheetConflict } from './measurementSheetDraft';

/** 別端末が保存した値と食い違ったときに、欄ごとの値を並べてどちらを使うか選ぶ。 */
export function MeasurementSheetConflictCard({ conflict, cells, quantityInput, items, showPieceNumber, busy, onResolve }: {
  conflict: MeasurementSheetConflict;
  cells: Record<string, string>;
  quantityInput: string;
  items: Array<{ id: string; measurementLabel: string; displayMarker?: string | number | null }>;
  showPieceNumber: boolean;
  busy: boolean;
  onResolve: (keep: 'saved' | 'mine') => void;
}) {
  const rows = [
    ...(conflict.quantity !== undefined
      ? [{ key: 'quantity', name: '個数', mine: quantityInput, saved: String(conflict.quantity ?? '') }]
      : []),
    ...conflict.cells.map((cell) => {
      const key = resultKey(cell.pieceIndex, cell.templateItemId);
      const item = items.find((it) => it.id === cell.templateItemId);
      const name = [showPieceNumber ? `個体${cell.pieceIndex + 1}` : '', String(item?.displayMarker ?? '').trim(), item?.measurementLabel]
        .filter(Boolean)
        .join(' ');
      // 自分が個数を減らして消す行に、自分の値は無い。
      const removed = cell.pieceIndex >= (parseQuantityInput(quantityInput) ?? 0);
      return { key, name, mine: removed ? '' : cells[key] ?? '', saved: cell.value ?? '' };
    })
  ];
  return (
    <Card title="別端末が値を保存済み" className="shrink-0">
      <div className="mb-2 max-h-40 overflow-auto">
        <table className="w-full text-left text-sm text-slate-700">
          <thead>
            <tr>
              <th />
              <th className="p-1">自分の値</th>
              <th className="p-1">保存済みの値</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-t border-slate-200">
                <th scope="row" className="p-1">{row.name}</th>
                <td className="p-1">{row.mine.trim() || '—'}</td>
                <td className="p-1">{row.saved || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" className="min-h-11" onClick={() => onResolve('saved')} disabled={busy}>
          保存済みの値を使う
        </Button>
        <Button type="button" variant="primary" className="min-h-11" onClick={() => onResolve('mine')} disabled={busy}>
          自分の値で上書き
        </Button>
      </div>
    </Card>
  );
}
