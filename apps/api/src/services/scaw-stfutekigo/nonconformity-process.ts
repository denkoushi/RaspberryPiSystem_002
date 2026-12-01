import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { Prisma } from '@prisma/client';

import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../production-schedule/constants.js';
import {
  SHARED_RESOURCE_CATEGORY_LOCATION,
  getResourceCategoryPolicy,
  isProductionScheduleCuttingResourceCd,
  isProductionScheduleGrindingResourceCd
} from '../production-schedule/policies/resource-category-policy.service.js';

export type NonconformityProcess = 'grinding' | 'cutting' | 'unknown';

export type NonconformityProcessInput = {
  id: string;
  manufacturingOrderNo: string | null;
  nonconformityContent: string | null;
};

type ProcessDeps = {
  storePath?: string;
  client?: Pick<typeof prisma, '$queryRaw'>;
};

const PROCESS_STORE_SCHEMA = 'hermes-retrieval-process/v1';
const PROCESS_IDS: readonly string[] = ['grinding', 'cutting', 'unknown'];
const DEFAULT_STORE_DIR = '/app/storage/hermes-search/runtime';

function defaultStorePath(): string {
  const causeStore = process.env.HERMES_RETRIEVAL_CAUSE_STORE;
  return path.join(causeStore ? path.dirname(causeStore) : DEFAULT_STORE_DIR, 'retrieval-process.jsonl');
}

/** Must match normalizeConditionText in scripts/hermes-search/retrieval/cause-categories.mjs. */
export function nonconformityTextSha256(text: string): string {
  const normalized = text.normalize('NFKC').replace(/\s+/gu, ' ').trim();
  return createHash('sha256').update(normalized).digest('hex');
}

async function readProcessStore(filePath: string): Promise<Map<string, NonconformityProcess>> {
  const byHash = new Map<string, NonconformityProcess>();
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      logger.warn({ code: (error as NodeJS.ErrnoException)?.code }, 'Nonconformity process store unreadable');
    }
    return byHash;
  }
  for (const line of raw.split('\n')) {
    try {
      const row = JSON.parse(line) as { schema?: unknown; textSha256?: unknown; categoryId?: unknown };
      if (
        row?.schema === PROCESS_STORE_SCHEMA &&
        typeof row.textSha256 === 'string' && /^[a-f0-9]{64}$/u.test(row.textSha256) &&
        typeof row.categoryId === 'string' && PROCESS_IDS.includes(row.categoryId)
      ) {
        byHash.set(row.textSha256, row.categoryId as NonconformityProcess);
      }
    } catch { /* A malformed line must not hide the rest. */ }
  }
  return byHash;
}

/** Orders whose routing alone settles grinding or cutting; mixed or empty ones are left out. */
async function readRoutingProcesses(
  orderNos: string[],
  client: Pick<typeof prisma, '$queryRaw'>
): Promise<Map<string, NonconformityProcess>> {
  const result = new Map<string, NonconformityProcess>();
  if (orderNos.length === 0) return result;
  try {
    const policy = await getResourceCategoryPolicy({ siteKey: SHARED_RESOURCE_CATEGORY_LOCATION });
    const rows = await client.$queryRaw<Array<{ productNo: string; resourceCd: string }>>(Prisma.sql`
      SELECT DISTINCT NULLIF(BTRIM("rowData"->>'ProductNo'), '') AS "productNo", UPPER(BTRIM("rowData"->>'FSIGENCD')) AS "resourceCd"
      FROM "CsvDashboardRow"
      WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
        AND NULLIF(BTRIM("rowData"->>'ProductNo'), '') IN (${Prisma.join(orderNos)})
        AND NULLIF(BTRIM("rowData"->>'FKOJUN'), '') IS NOT NULL
        AND NULLIF(BTRIM("rowData"->>'FSIGENCD'), '') IS NOT NULL`);
    const seen = new Map<string, { grinding: boolean; cutting: boolean }>();
    for (const { productNo, resourceCd } of rows) {
      const flags = seen.get(productNo) ?? { grinding: false, cutting: false };
      if (isProductionScheduleGrindingResourceCd(resourceCd, policy)) flags.grinding = true;
      else if (isProductionScheduleCuttingResourceCd(resourceCd, policy)) flags.cutting = true;
      seen.set(productNo, flags);
    }
    for (const [productNo, { grinding, cutting }] of seen) {
      if (grinding !== cutting) result.set(productNo, grinding ? 'grinding' : 'cutting');
    }
  } catch (error) {
    logger.warn({ errorName: (error as Error)?.name }, 'Nonconformity process routing lookup failed');
    result.clear();
  }
  return result;
}

/**
 * Grinding/cutting of each nonconformity: the routing of its manufacturing order when it is
 * unambiguous, otherwise the offline classification keyed by the content hash. Never throws.
 */
export async function resolveNonconformityProcesses(
  items: ReadonlyArray<NonconformityProcessInput>,
  deps: ProcessDeps = {}
): Promise<Map<string, NonconformityProcess>> {
  const orderNoOf = (item: NonconformityProcessInput) => item.manufacturingOrderNo?.trim() || null;
  const orderNos = [...new Set(items.flatMap((item) => orderNoOf(item) ?? []))];
  const routing = await readRoutingProcesses(orderNos, deps.client ?? prisma);
  const rest = items.filter((item) => !routing.has(orderNoOf(item) ?? ''));
  const stored = rest.length > 0 ? await readProcessStore(deps.storePath ?? defaultStorePath()) : new Map();
  return new Map(
    items.map((item) => [
      item.id,
      routing.get(orderNoOf(item) ?? '') ??
        (item.nonconformityContent ? stored.get(nonconformityTextSha256(item.nonconformityContent)) : undefined) ??
        'unknown'
    ])
  );
}
