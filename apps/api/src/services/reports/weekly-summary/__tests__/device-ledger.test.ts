import { expect, it, vi } from 'vitest';

import { loadWeeklySummaryPageData } from '../weekly-summary-report.service.js';
import { buildWeeklySummaryJson } from '../weekly-summary-json.js';

const db = vi.hoisted(() => ({
  inventoryItem: { findMany: async () => [] },
  inventoryTransaction: { findMany: async () => [], groupBy: async () => [] },
  clientDevice: { findMany: vi.fn() },
  clientInventory: { findMany: vi.fn() },
  networkDevice: { findMany: vi.fn() },
}));
vi.mock('../../../../lib/prisma.js', () => ({ prisma: db }));
vi.mock('../../../production-schedule/resource-master.service.js', () => ({ getResourceNameMapByResourceCds: () => ({}) }));
vi.mock('../daily-inspection.service.js', () => ({
  loadDailyInspections: () => ({ days: [], machines: [], riggings: [], instruments: [] }),
}));
vi.mock('../self-inspection.service.js', () => ({
  loadSelfInspectionSummary: () => ({ periodDays: 90, parts: [], policy: { cpkThreshold: 1.67 } }),
}));
vi.mock('../part-coverage.service.js', () => ({ loadPartCoverage: () => ({ machines: [] }) }));

it('機器台帳は報告のある端末を管理名と用途で載せ、掲載対象のネットワーク機器は4列だけ載せる', async () => {
  db.clientDevice.findMany.mockResolvedValue([
    { name: 'A', statusClientId: 'test-server', isSignage: false },
    { name: 'B', statusClientId: 'terminal', isSignage: false },
    { name: 'C', statusClientId: 'display', isSignage: true },
    { name: 'D', statusClientId: 'tablet', isSignage: false },
  ]);
  const fields = {
    body: 'Raspberry Pi 5 Model B', cpu: 'Cortex-A76 4コア 2.4GHz', memory: '8GB',
    storage: 'CT1000X9SSD9', storageType: 'USB SSD', capacity: '1TB',
  };
  db.clientInventory.findMany.mockResolvedValue(['test-server', 'terminal', 'display'].map(clientId => ({ ...fields, clientId })));
  db.networkDevice.findMany.mockResolvedValue([{
    role: '親機', autoMaker: 'TP-Link', maker: '手入力', autoModel: 'Archer AX55', spec: 'Wi-Fi 6',
    ssid: '非表示', bssid: '非表示',
  }]);

  const data = await loadWeeklySummaryPageData('2026-12-02');
  expect(db.networkDevice.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { included: true } }));
  expect(data.ledger.clients).toEqual([
    { group: 'サーバー', name: 'A', ...fields },
    { group: 'キオスク', name: 'B', ...fields },
    { group: 'サイネージ', name: 'C', ...fields },
  ]);
  expect(data.ledger.network).toEqual([{ role: '親機', maker: 'TP-Link', model: 'Archer AX55', spec: 'Wi-Fi 6' }]);
  const ledger = buildWeeklySummaryJson(data).機器台帳;
  expect(ledger.端末[0]).toEqual({
    区分: 'サーバー', 端末: 'A', 本体: fields.body, CPU: fields.cpu, メモリ: '8GB',
    ストレージ: fields.storage, 種類: 'USB SSD', 容量: '1TB',
  });
  expect(ledger.ネットワーク機器).toEqual([{ 役割: '親機', メーカー: 'TP-Link', 型番: 'Archer AX55', 規格: 'Wi-Fi 6' }]);
});
