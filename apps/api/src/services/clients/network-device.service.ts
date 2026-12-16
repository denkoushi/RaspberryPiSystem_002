import type { NetworkDevice } from '@prisma/client';
import { z } from 'zod';

import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';

const reportedText = z.string().trim().max(255).refine(value => !value.includes(String.fromCharCode(0))).nullish().transform(value => value || undefined);
const inventorySchema = z.object({
  body: reportedText,
  cpu: reportedText,
  memory: reportedText,
  storage: reportedText,
  storageType: reportedText,
  capacity: reportedText,
  manfid: reportedText,
  wifi: z.object({
    bssid: z.string().regex(/^(?:[\da-f]{2}:){5}[\da-f]{2}$/i).toLowerCase(),
    ssid: reportedText,
    frequency: z.number().int().positive().max(100000).nullish(),
    maker: reportedText,
    model: reportedText,
    modelNumber: reportedText,
    deviceName: reportedText,
    spec: reportedText
  }).nullish()
});

export async function saveInventory(clientId: string, report: unknown, receivedAt: Date) {
  const parsed = inventorySchema.safeParse(report);
  if (!parsed.success || !Object.values(parsed.data).some(Boolean)) return;
  const { wifi, ...hardware } = parsed.data;
  await prisma.$transaction(async tx => {
    if (wifi) {
      // キャッシュに WPS がない回も、前回読めた値と手入力は残す。
      const observed = {
        ssid: wifi.ssid,
        autoMaker: wifi.maker,
        autoModel: wifi.model,
        autoSpec: wifi.spec,
        modelNumber: wifi.modelNumber,
        deviceName: wifi.deviceName,
        lastSeenAt: receivedAt
      };
      await tx.networkDevice.upsert({
        where: { bssid: wifi.bssid },
        create: { bssid: wifi.bssid, ...observed },
        update: observed
      });
    }
    // wifi 省略は取得失敗、明示的な null は未接続。
    // 本体・ストレージは毎回まるごと置き換える(読めなかった欄に前の部品の値を残さない)。
    const values = {
      body: hardware.body ?? null,
      cpu: hardware.cpu ?? null,
      memory: hardware.memory ?? null,
      storage: hardware.storage ?? null,
      storageType: hardware.storageType ?? null,
      capacity: hardware.capacity ?? null,
      manfid: hardware.manfid ?? null,
      bssid: wifi === null ? null : wifi?.bssid,
      frequency: wifi === undefined ? undefined : wifi?.frequency ?? null,
      receivedAt
    };
    await tx.clientInventory.upsert({
      where: { clientId },
      create: { clientId, ...values },
      update: values
    });
  });
}

export function networkFields(device: NetworkDevice) {
  return {
    role: device.role,
    maker: device.autoMaker ?? device.maker,
    model: device.autoModel ?? device.model,
    spec: device.autoSpec ?? device.spec
  };
}

export async function listNetworkDevices() {
  const devices = await prisma.networkDevice.findMany({
    include: { inventories: { select: { clientId: true } } },
    orderBy: [{ ssid: 'asc' }, { id: 'asc' }]
  });
  const clients = await prisma.clientDevice.findMany({
    where: { statusClientId: { in: devices.flatMap(d => d.inventories.map(i => i.clientId)) } },
    select: { statusClientId: true, name: true },
    orderBy: { name: 'asc' }
  });
  return devices.map(device => {
    const connected = new Set(device.inventories.map(i => i.clientId));
    return {
      id: device.id,
      ssid: device.ssid,
      automatic: device.bssid !== null,
      included: device.included,
      ...networkFields(device),
      readOnly: {
        maker: Boolean(device.autoMaker),
        model: Boolean(device.autoModel),
        spec: Boolean(device.autoSpec)
      },
      clients: clients.filter(c => c.statusClientId && connected.has(c.statusClientId)).map(c => c.name)
    };
  });
}

const manualText = z.string().trim().max(255).refine(value => !value.includes(String.fromCharCode(0))).transform(value => value || null).optional();
export const networkEditSchema = z.object({
  role: manualText,
  maker: manualText,
  model: manualText,
  spec: manualText,
  included: z.boolean().optional()
}).strict();

export async function updateNetworkDevice(id: string, data: z.infer<typeof networkEditSchema>) {
  // 表示後に自動取得された欄も、更新と同じSQLで保護する。
  const result = await prisma.networkDevice.updateMany({
    where: {
      id,
      ...(data.maker !== undefined && { autoMaker: null }),
      ...(data.model !== undefined && { autoModel: null }),
      ...(data.spec !== undefined && { autoSpec: null })
    },
    data
  });
  if (!result.count) throw new ApiError(409, '機器が存在しないか、自動取得した欄が含まれています。');
  return { id };
}

/** 端末が報告した本体とストレージの型番を clientId ごとに返す。週次サマリーの機器台帳と管理画面で同じ値を使う。 */
export async function loadClientInventories(clientIds?: string[]) {
  const rows = await prisma.clientInventory.findMany({
    ...(clientIds ? { where: { clientId: { in: clientIds } } } : {}),
    select: { clientId: true, body: true, cpu: true, memory: true, storage: true, storageType: true, capacity: true },
  });
  return new Map(rows.map(({ clientId, ...inventory }) => [clientId, inventory]));
}
