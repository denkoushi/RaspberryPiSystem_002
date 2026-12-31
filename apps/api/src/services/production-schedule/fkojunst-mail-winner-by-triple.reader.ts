import { Prisma, type PrismaClient } from '@prisma/client';

import { forEachWithPause } from '../../lib/for-each-with-pause.js';
import { toTrimmedString as normalizeToken } from '../../lib/string-normalize.js';
import { buildFkojunstMailStatusKey } from './fkojunst-mail-status-key.js';
import { normalizeProductionScheduleResourceCd } from './policies/resource-category-policy.service.js';
import { buildMaxProductNoWinnerCondition } from './row-resolver/index.js';

export type ScheduleWinnerRow = { id: string; ProductNo: string | null; FKOJUN: string | null; FSIGENCD: string | null };

export type FkojunstMailWinnerTripleClient = Pick<PrismaClient, '$queryRaw'>;

/** 生産日程の winner の行を、整える前の値で読む。 */
export function readScheduleWinnerRows(client: FkojunstMailWinnerTripleClient, productionScheduleDashboardId: string) {
  return client.$queryRaw<ScheduleWinnerRow[]>(Prisma.sql`
    SELECT "id", "rowData"->>'ProductNo' AS "ProductNo", "rowData"->>'FKOJUN' AS "FKOJUN",
      "rowData"->>'FSIGENCD' AS "FSIGENCD"
    FROM "CsvDashboardRow"
    WHERE "csvDashboardId" = ${productionScheduleDashboardId}
      AND ${buildMaxProductNoWinnerCondition('CsvDashboardRow')}
  `);
}

/** 製造オーダ(ProductNo)と工順の組のキー。付け替えの証拠を winner のある工程に絞るのに使う。 */
export const buildFkojunstWinnerProcessKey = (productNo: string, fkojun: string): string => `${productNo}\u0000${fkojun}`;

export type FkojunstMailWinnerTripleInput = {
  fkojun: string;
  fkoteicd: string;
  fsezono: string;
};

/**
 * メール側の実3キー（dedupe 済み想定）ごとに、生産スケジュール幕の winner `CsvDashboardRow.id` を引く。
 * PostgreSQL のバインド上限を超えないよう、複合キーをチャンクして `$queryRaw` を逐次実行する。
 */
export async function findFkojunstMailWinnerIdsByMailTriples(params: {
  client: FkojunstMailWinnerTripleClient;
  productionScheduleDashboardId: string;
  triples: FkojunstMailWinnerTripleInput[];
  chunkSize?: number;
  /** 渡すと、全 winner の (ProductNo, FKOJUN) を入れる。 */
  winnerProcessKeys?: Set<string>;
  /** 読み済みの winner の行。渡すと DB を読まない。 */
  scheduleRows?: readonly ScheduleWinnerRow[];
}): Promise<Map<string, string>> {
  const keyToTriple = new Map<string, FkojunstMailWinnerTripleInput>();
  await forEachWithPause(params.triples, (t) => {
    const fkojun = normalizeToken(t.fkojun);
    const fkoteicd = normalizeProductionScheduleResourceCd(normalizeToken(t.fkoteicd));
    const fsezono = normalizeToken(t.fsezono);
    if (fkojun.length === 0 || fkoteicd.length === 0 || fsezono.length === 0) {
      return;
    }
    keyToTriple.set(buildFkojunstMailStatusKey({ fkojun, fkoteicd, fsezono }), { fkojun, fkoteicd, fsezono });
  });

  const uniqueTriples = [...keyToTriple.values()];
  if (uniqueTriples.length === 0) {
    return new Map();
  }

  const requestedKeys = new Set<string>();
  await forEachWithPause(uniqueTriples, (triple) => {
    requestedKeys.add(buildFkojunstMailStatusKey({
      fkojun: triple.fkojun,
      fkoteicd: triple.fkoteicd,
      fsezono: triple.fsezono,
    }));
  });

  const winnerRows = params.scheduleRows
    ?? await readScheduleWinnerRows(params.client, params.productionScheduleDashboardId);

  const winnerIdByKey = new Map<string, string>();
  await forEachWithPause(winnerRows, (row) => {
    const fkojun = normalizeToken(row.FKOJUN);
    const fkoteicd = normalizeProductionScheduleResourceCd(normalizeToken(row.FSIGENCD));
    const fsezono = normalizeToken(row.ProductNo);
    if (fkojun.length === 0 || fkoteicd.length === 0 || fsezono.length === 0) return;
    params.winnerProcessKeys?.add(buildFkojunstWinnerProcessKey(fsezono, fkojun));
    const key = buildFkojunstMailStatusKey({ fkojun, fkoteicd, fsezono });
    if (requestedKeys.has(key)) {
      winnerIdByKey.set(key, row.id);
    }
  });

  return winnerIdByKey;
}

