import { prisma } from '../../lib/prisma.js';
import { normalizeWorkInstructionPartNumber } from '../work-instructions/domain/normalization.js';
import { resolveNonconformityProcesses, type NonconformityProcess } from './nonconformity-process.js';

export type ScawStFutekigoReadItem = {
  id: string;
  discoveredOn: string | null;
  originDepartmentName: string | null;
  remarks: string | null;
  nonconformityContent: string | null;
  dispositionContent: string | null;
  correctiveContent1: string | null;
  correctiveContent2: string | null;
  partName: string | null;
  machineName: string | null;
};

/** 起因部署コード: 三島工場製造部機械課 */
export const MACHINE_SHOP_DEPARTMENT_CODE = '110507051';

export type ScawStFutekigoMachineShopItem = ScawStFutekigoReadItem & {
  partNumber: string;
  process: NonconformityProcess;
};

export type ScawStFutekigoCurrentRepository = {
  readCurrentByPartNumber(partNumber: string): Promise<ReadonlyArray<ScawStFutekigoReadItem>>;
  readCurrentMachineShop(): Promise<ReadonlyArray<ScawStFutekigoMachineShopItem>>;
};

type ScawStFutekigoCurrentDbRow = {
  id: string;
  nonconformityNo: string;
  partNumber?: string | null;
  discoveredOn: Date | string | null;
  originDepartmentName: string | null;
  remarks: string | null;
  nonconformityContent: string | null;
  dispositionContent: string | null;
  correctiveContent1: string | null;
  correctiveContent2: string | null;
  partName: string | null;
  machineName: string | null;
};

function toDateOnly(value: Date | string | null): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 10) : null;
}

function toReadItem(row: ScawStFutekigoCurrentDbRow): ScawStFutekigoReadItem {
  return {
    id: row.id,
    discoveredOn: toDateOnly(row.discoveredOn),
    originDepartmentName: row.originDepartmentName,
    remarks: row.remarks,
    nonconformityContent: row.nonconformityContent,
    dispositionContent: row.dispositionContent,
    correctiveContent1: row.correctiveContent1,
    correctiveContent2: row.correctiveContent2,
    partName: row.partName,
    machineName: row.machineName
  };
}

const CURRENT_SELECT = {
  id: true,
  nonconformityNo: true,
  partNumber: true,
  discoveredOn: true,
  originDepartmentName: true,
  remarks: true,
  nonconformityContent: true,
  dispositionContent: true,
  correctiveContent1: true,
  correctiveContent2: true,
  partName: true,
  machineName: true
} as const;

const CURRENT_ORDER_BY = [
  { discoveredOn: { sort: 'desc', nulls: 'last' } },
  { nonconformityNo: 'desc' }
] as const;

/**
 * Reads only the active rows from the persisted current projection.  The
 * production schedule is intentionally absent from this query: enrichment is
 * performed by the ingest projection and remains durable after schedule rows
 * change or disappear.
 */
export class PrismaScawStFutekigoCurrentRepository implements ScawStFutekigoCurrentRepository {
  async readCurrentByPartNumber(partNumber: string): Promise<ReadonlyArray<ScawStFutekigoReadItem>> {
    const rows = await prisma.scawStfutekigoCurrent.findMany({
      where: {
        partNumber,
        isPresentInLatestSnapshot: true
      },
      select: CURRENT_SELECT,
      orderBy: [...CURRENT_ORDER_BY]
    });
    return rows.map(toReadItem);
  }

  async readCurrentMachineShop(): Promise<ReadonlyArray<ScawStFutekigoMachineShopItem>> {
    const rows = await prisma.scawStfutekigoCurrent.findMany({
      where: {
        originDepartmentCode: MACHINE_SHOP_DEPARTMENT_CODE,
        partNumber: { not: null },
        isPresentInLatestSnapshot: true
      },
      select: { ...CURRENT_SELECT, manufacturingOrderNo: true },
      orderBy: [...CURRENT_ORDER_BY]
    });
    const withPart = rows.filter((row) => row.partNumber);
    const processes = await resolveNonconformityProcesses(withPart);
    return withPart.flatMap((row) =>
      row.partNumber
        ? [{ ...toReadItem(row), partNumber: row.partNumber, process: processes.get(row.id) ?? 'unknown' }]
        : []
    );
  }
}

/** Read facade used by HTTP and future non-HTTP adapters. */
export class ScawStFutekigoReadService {
  constructor(
    private readonly repository: ScawStFutekigoCurrentRepository =
      new PrismaScawStFutekigoCurrentRepository()
  ) {}

  readCurrentByPartNumber(partNumber: string): Promise<ReadonlyArray<ScawStFutekigoReadItem>> {
    const normalized = normalizeWorkInstructionPartNumber(partNumber);
    if (!normalized) return Promise.resolve([]);
    return this.repository.readCurrentByPartNumber(normalized);
  }

  readCurrentMachineShop(): Promise<ReadonlyArray<ScawStFutekigoMachineShopItem>> {
    return this.repository.readCurrentMachineShop();
  }
}
