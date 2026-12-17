import { jstDate } from '../../../lib/jst-date.js';
import {
  aggregateInventoryDashboard,
  dashboardPeriod,
  type DashboardIssueRow,
  type DashboardItemRow,
} from '../../item-inventory/inventory-dashboard.js';

const WEEKS = 12;
/** 送付日の前日までの12週。ほかのページと同じく送付日当日は含めない(月曜送付なら前週が「今週」)。 */
export function inventoryPeriod(sendDateYmd: string) {
  const end = new Date(Date.parse(`${sendDateYmd}T00:00:00+09:00`) - 1);
  return { start: dashboardPeriod(WEEKS, end).start, end };
}

type Compartment = DashboardItemRow['compartments'][number] & {
  reorderPoint: number | null;
  lastIssuedAt: Date | null;
};
type Item = Pick<DashboardItemRow, 'id' | 'name'> & { model: string | null; compartments: Compartment[] };
type Issue = Omit<DashboardIssueRow, 'compartment'>;

const gap = (c: Compartment) => c.reorderPoint == null ? Infinity : c.stockQuantity - c.reorderPoint;

/** 持出は品目単位。発注点は区画単位なので、在庫との差が最小の区画の値を対で載せる。 */
export function aggregateInventoryUsage(items: Item[], issues: Issue[], end: Date) {
  const dashboard = aggregateInventoryDashboard(
    items.map(item => ({ ...item, toolName: null, maker: null, unit: null, unitPrice: null })),
    issues.map(issue => ({ ...issue, compartment: null })),
    WEEKS, end,
  );
  const byId = new Map(items.map(item => [item.id, item]));
  const rows = dashboard.items.map(({ id, name, stock, weekly, issued }) => {
    const { model, compartments } = byId.get(id)!;
    const closest = compartments.filter(c => c.reorderPoint != null).sort((a, b) => gap(a) - gap(b))[0];
    const last = compartments.reduce<Date | null>((latest, { lastIssuedAt }) =>
      lastIssuedAt && (!latest || lastIssuedAt > latest) ? lastIssuedAt : latest, null);
    const lastIssued = last ? jstDate(last).slice(5).split('-').map(Number).join('/') : null;
    return {
      name, model, weekly, issued, lastIssued,
      stock: closest?.stockQuantity ?? stock, reorderPoint: closest?.reorderPoint ?? null,
    };
  });
  const low = (row: typeof rows[number]) => row.reorderPoint != null && row.stock <= row.reorderPoint;
  const mostIssued = (a: typeof rows[number], b: typeof rows[number]) =>
    b.issued - a.issued || a.name.localeCompare(b.name, 'ja');
  return {
    weeks: dashboard.weeks,
    total: dashboard.totalIssued,
    itemCount: items.length,
    machines: dashboard.machineUsage.map(({ machineId, name, issued }) => ({
      name: machineId === null ? '記録なし' : name, issued, unrecorded: machineId === null,
    })),
    low: rows.filter(low).sort((a, b) => (a.stock - a.reorderPoint!) - (b.stock - b.reorderPoint!) || mostIssued(a, b)),
    top: rows.filter(row => row.issued > 0 && !low(row)).sort(mostIssued).slice(0, 4),
    idle: rows.filter(row => !row.issued).map(({ name, model, stock }) => ({ name, model, stock }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ja')),
  };
}

export type InventoryUsage = ReturnType<typeof aggregateInventoryUsage>;
