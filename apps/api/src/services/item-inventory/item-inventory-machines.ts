import { isSendaiMachineNumber, resolveMachineFactory, sendaiMachineNumber } from '../tools/machine-factory.js';
import type { ProductionSchedulePlant } from '../production-schedule/plant.js';
import { toUpperTrimmedCode } from '../../lib/string-normalize.js';
import { getSendaiResourceCds, isSendaiResourceGroupCd } from '../production-schedule/resource-master.service.js';
import type { Prisma, PrismaClient } from '@prisma/client';
import { ApiError } from '../../lib/errors.js';
import { DEFAULT_INVENTORY_PLANT, inventoryPlantMismatch, runSerializable } from './item-inventory.helpers.js';

const machineSelect = { id: true, name: true, shortName: true, equipmentManagementNumber: true } as const;

type MachineSite = { resourceCd: string | null; equipmentManagementNumber: string };

function inPlant(machine: MachineSite, sendai: ReadonlySet<string>, plant: ProductionSchedulePlant) {
  if (plant === 'mishima' && isSendaiMachineNumber(machine.equipmentManagementNumber)) return false;
  return resolveMachineFactory(machine.resourceCd, sendai) === (plant === 'sendai' ? 'SENDAI' : 'MISHIMA');
}

async function createMissingSendaiMachines(db: PrismaClient, sendai: Set<string>,
  machines: { resourceCd: string | null; equipmentManagementNumber: string }[]) {
  const missing = new Set(sendai);
  const numbers = new Set<string>();
  for (const machine of machines) {
    missing.delete(toUpperTrimmedCode(machine.resourceCd ?? ''));
    numbers.add(machine.equipmentManagementNumber);
  }
  if (!missing.size) return;
  const resources = await db.productionScheduleResourceMaster.findMany({
    select: { resourceCd: true, resourceName: true, resourceGroupCd: true },
    orderBy: [{ resourceCd: 'asc' }, { resourceName: 'asc' }],
  });
  const data: Prisma.MachineCreateManyInput[] = [];
  for (const row of resources) {
    const resourceCd = toUpperTrimmedCode(row.resourceCd);
    if (!isSendaiResourceGroupCd(row.resourceGroupCd) || !missing.delete(resourceCd)) continue;
    const base = sendaiMachineNumber(resourceCd);
    let number = base;
    for (let n = 2; numbers.has(number); n++) number = `${base}:${n}`;
    numbers.add(number);
    data.push({ resourceCd, name: row.resourceName.trim() || resourceCd, equipmentManagementNumber: number });
  }
  // Concurrent terminals derive the same numbers. The unique index arbitrates their inserts.
  if (data.length) return db.machine.createMany({ data, skipDuplicates: true });
}

export async function listMachines(db: PrismaClient, clientDeviceId: string, plant: ProductionSchedulePlant = DEFAULT_INVENTORY_PLANT) {
  const readMachines = () => db.machine.findMany({
    select: { ...machineSelect, resourceCd: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  const [existing, orders, sendaiResourceCds] = await Promise.all([
    readMachines(),
    db.kioskInventoryMachineOrder.findMany({ where: { clientDeviceId }, orderBy: { position: 'asc' }, select: { machineId: true } }),
    getSendaiResourceCds(),
  ]);
  const added = plant === 'sendai' && await createMissingSendaiMachines(db, sendaiResourceCds, existing);
  const allMachines = added ? await readMachines() : existing;
  const machines = allMachines.filter(machine => inPlant(machine, sendaiResourceCds, plant))
    .map(machine => ({ id: machine.id, name: machine.name, shortName: machine.shortName, equipmentManagementNumber: machine.equipmentManagementNumber }));
  const byId = new Map(machines.map(machine => [machine.id, machine]));
  const saved = orders.flatMap(order => {
    const machine = byId.get(order.machineId);
    byId.delete(order.machineId);
    return machine ? [machine] : [];
  });
  return [...saved, ...byId.values()];
}

export async function saveMachineOrder(db: PrismaClient, clientDeviceId: string, machineIds: string[], plant: ProductionSchedulePlant = DEFAULT_INVENTORY_PLANT) {
  if (new Set(machineIds).size !== machineIds.length) throw new ApiError(400, '加工機IDが重複しています');
  await runSerializable(db, async tx => {
    const machines = await tx.machine.findMany({ select: { id: true, resourceCd: true, equipmentManagementNumber: true } });
    const sendai = await getSendaiResourceCds();
    const plantIds = new Set(machines.filter(m => inPlant(m, sendai, plant)).map(m => m.id));
    if (machineIds.some(id => !plantIds.has(id))) {
      throw new ApiError(400, '選択した工場以外の加工機は指定できません');
    }
    await tx.kioskInventoryMachineOrder.deleteMany({ where: { clientDeviceId, machineId: { in: [...plantIds] } } });
    await tx.kioskInventoryMachineOrder.createMany({ data: machineIds.map((machineId, position) => ({ clientDeviceId, machineId, position })) });
  });
}

export async function assertPlantMachine(db: Prisma.TransactionClient, machineId: string, plant: ProductionSchedulePlant = DEFAULT_INVENTORY_PLANT) {
  const machine = await db.machine.findUnique({ where: { id: machineId }, select: { resourceCd: true, equipmentManagementNumber: true } });
  if (!machine) throw new ApiError(400, '加工機が見つかりません');
  await checkMachinePlant(machine, plant);
}

export async function checkMachinePlant(machine: MachineSite, plant: ProductionSchedulePlant) {
  const sendai = await getSendaiResourceCds();
  if (!inPlant(machine, sendai, plant)) {
    const otherPlant = plant === 'sendai' ? 'mishima' : 'sendai';
    if (inPlant(machine, sendai, otherPlant)) {
      throw inventoryPlantMismatch(otherPlant, '加工機');
    }
    throw new ApiError(400, '選択した工場以外の加工機は指定できません');
  }
}
