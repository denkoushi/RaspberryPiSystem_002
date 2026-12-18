import type { NetworkDevice, NetworkRadio } from '@prisma/client';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/client';
import { z } from 'zod';

import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';

import { matchingDeviceId, radioBand, sameMachine } from './network-radio.js';

export const bssidSchema = z.string().regex(/^(?:[\da-f]{2}:){5}[\da-f]{2}$/i).toLowerCase();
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
    bssid: bssidSchema,
    ssid: reportedText,
    frequency: z.number().int().positive().max(100000).nullish(),
    maker: reportedText,
    model: reportedText,
    modelNumber: reportedText,
    deviceName: reportedText,
    spec: reportedText
  }).nullish()
});

const radioIdentity = { bssid: true, ssid: true, deviceId: true } as const;
const sameMiddleBytes = (bssid: string) => ({ contains: bssid.slice(2, 15) });

export async function saveInventory(clientId: string, report: unknown, receivedAt: Date) {
  const parsed = inventorySchema.safeParse(report);
  if (!parsed.success) return;
  const { wifi, ...hardware } = parsed.data;
  const hasHardware = Object.values(hardware).some(Boolean);
  if (wifi === undefined && !hasHardware) return;
  await prisma.$transaction(async tx => {
    let legacyBssid: string | null | undefined = wifi === null ? null : undefined;
    if (wifi) {
      const where = { bssid: wifi.bssid };
      const legacyDevice = await tx.networkDevice.findUnique({ where, select: { bssid: true } });
      legacyBssid = legacyDevice?.bssid ?? null;
      let deviceId: string | null = null;
      if (wifi.ssid && !await tx.networkRadio.findUnique({ where, select: { bssid: true } })) {
        const candidates = await tx.networkRadio.findMany({
          where: { deviceId: { not: null }, bssid: sameMiddleBytes(wifi.bssid) },
          select: radioIdentity
        });
        deviceId = matchingDeviceId(wifi, candidates);
      }
      // キャッシュに WPS がない回も、前回読めた値と手入力は残す。
      const observed = {
        ssid: wifi.ssid,
        frequency: wifi.frequency ?? undefined,
        autoMaker: wifi.maker,
        autoModel: wifi.model,
        autoSpec: wifi.spec,
        modelNumber: wifi.modelNumber,
        deviceName: wifi.deviceName,
        lastSeenAt: receivedAt
      };
      await tx.networkRadio.upsert({
        where,
        create: { bssid: wifi.bssid, deviceId, ...observed },
        update: observed
      });
    }
    // wifi 省略は取得失敗、明示的な null は未接続。
    // 本体・ストレージは毎回まるごと置き換える(読めなかった欄に前の部品の値を残さない)。
    // 無線の切断だけの報告(本体の欄が1つも無い)では、保存済みの本体・ストレージを残す。
    const values = {
      ...(hasHardware && {
        body: hardware.body ?? null,
        cpu: hardware.cpu ?? null,
        memory: hardware.memory ?? null,
        storage: hardware.storage ?? null,
        storageType: hardware.storageType ?? null,
        capacity: hardware.capacity ?? null,
        manfid: hardware.manfid ?? null
      }),
      bssid: legacyBssid,
      radioBssid: wifi === null ? null : wifi?.bssid,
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

export async function assignNetworkRadio(bssid: string, assignment: { deviceId: string | null } | { newDevice: true }) {
  return prisma.$transaction(async tx => {
    const radio = await tx.networkRadio.update({
      where: { bssid },
      data: 'newDevice' in assignment ? { device: { create: {} } } : { deviceId: assignment.deviceId },
      select: radioIdentity
    });
    const { deviceId } = radio;
    if (deviceId && radio.ssid) {
      // 更新後の割当で、未割当の各電波から見ても候補がこの1台だけか確かめる。
      const group = await tx.networkRadio.findMany({
        where: { bssid: sameMiddleBytes(bssid) },
        select: radioIdentity
      });
      const matches = group.filter(r => !r.deviceId && sameMachine(radio, r) && matchingDeviceId(r, group) === deviceId);
      if (matches.length) {
        await tx.networkRadio.updateMany({
          where: { bssid: { in: matches.map(r => r.bssid) }, deviceId: null },
          data: { deviceId }
        });
      }
    }
    return { deviceId };
  }).catch(error => {
    if (error instanceof PrismaClientKnownRequestError) {
      if (error.code === 'P2003') throw new ApiError(404, '機器が見つかりません。');
      if (error.code === 'P2025') throw new ApiError(404, '電波が見つかりません。');
    }
    throw error;
  });
}

export function autoFields(radios: NetworkRadio[]) {
  const source = radios.find(r => r.autoModel);
  return {
    maker: source?.autoMaker || radios.find(r => r.autoMaker)?.autoMaker || null,
    model: source?.autoModel ?? null,
    // 1台の 2.4GHz と 5GHz で世代が違って読める(例 Wi-Fi 4 と Wi-Fi 5)ので、新しい世代を機械の規格にする。
    spec: radios.map(r => r.autoSpec).filter((s): s is string => Boolean(s))
      .sort((a, b) => wifiGeneration(b) - wifiGeneration(a))[0] ?? null
  };
}

const wifiGeneration = (spec: string) => Number(/Wi-Fi\s*(\d+)/i.exec(spec)?.[1] ?? 0);

// 手入力を自動の値より優先する。週次台帳と旧画面用の一覧の両方でこれを使う。
export function networkFields(
  device: Pick<NetworkDevice, 'role' | 'maker' | 'model' | 'spec'>,
  auto: ReturnType<typeof autoFields>
) {
  return {
    role: device.role,
    maker: device.maker || auto.maker,
    model: device.model || auto.model,
    spec: device.spec || auto.spec
  };
}

// 古い列と行は後の PR で消す。
export function visibleNetworkDevices() {
  return { supersededAt: null };
}

export async function listNetworkDevices() {
  const [devices, unassigned] = await Promise.all([
    prisma.networkDevice.findMany({
      where: visibleNetworkDevices(),
      select: {
        id: true, role: true, maker: true, model: true, spec: true, included: true,
        radios: {
          orderBy: { bssid: 'asc' },
          include: { inventories: { select: { clientId: true } } }
        }
      },
      orderBy: [{ role: 'asc' }, { id: 'asc' }]
    }),
    prisma.networkRadio.findMany({
      where: { deviceId: null }, orderBy: { bssid: 'asc' },
      select: { bssid: true, ssid: true, frequency: true, lastSeenAt: true }
    })
  ]);
  const ids = devices.flatMap(d => d.radios.flatMap(r => r.inventories.map(i => i.clientId)));
  const clients = await prisma.clientDevice.findMany({
    where: { statusClientId: { in: ids } },
    select: { statusClientId: true, name: true },
    orderBy: { name: 'asc' }
  });
  const namesById = new Map<string, string[]>();
  for (const { statusClientId, name } of clients) {
    if (statusClientId === null) continue;
    const names = namesById.get(statusClientId) ?? [];
    names.push(name);
    namesById.set(statusClientId, names);
  }
  const clientNames = (inventories: { clientId: string }[]) =>
    [...new Set(inventories.map(i => i.clientId))].flatMap(id => namesById.get(id) ?? []);
  return {
    devices: devices.map(device => {
      const radios = device.radios.map(({ bssid, ssid, frequency, inventories }) => ({
        bssid, ssid, band: radioBand(frequency), clients: clientNames(inventories)
      }));
      return {
        ...device, auto: autoFields(device.radios), radios,
        clients: clientNames(device.radios.flatMap(r => r.inventories))
      };
    }),
    unassignedRadios: unassigned.map(({ frequency, ...radio }) => ({ ...radio, band: radioBand(frequency) }))
  };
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
  const result = await prisma.networkDevice.updateMany({ where: { id }, data });
  if (!result.count) throw new ApiError(404, '機器が見つかりません。');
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
