import { filterActivePlacements } from '../placement-completion.service.js';
import { Prisma } from '@prisma/client';
import {
  buildTokenGroupsForSearch,
  normalizePartSearchQuery,
  partSearchTermVariantsForIlike
} from '@raspi-system/part-search-core';

import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../production-schedule/constants.js';
import { readWithoutJit } from '../../production-schedule/grinding-planning-board-load-without-jit.js';
import { buildMaxProductNoWinnerCondition } from '../../production-schedule/row-resolver/index.js';
import { buildScheduleRowPresenceValue, readScheduleRowPresence } from '../../production-schedule/schedule-row-presence.service.js';
import { escapeForIlike } from './part-search-normalize.js';
import { wrapJsonTextFieldForPartSearchComparable } from './part-search-field-comparable-sql.js';
import { resolveFseibansMatchingMachineNameQuery } from './part-search-machine-name-fseibans.service.js';
import type { PartPlacementSearchHitDto, PartPlacementSearchSuggestResult } from './part-search.types.js';

const CURRENT_LIMIT = 30;
const SCHEDULE_LIMIT = 30;

type BranchStateSqlRow = {
  slipKind: string | null;
  scheduleSnapshot: unknown;
  id: string;
  manufacturingOrderBarcodeRaw: string;
  branchNo: number;
  shelfCodeRaw: string;
  csvDashboardRowId: string | null;
  fhinmei: string | null;
  fhincd: string | null;
  fseiban: string | null;
  product_no: string | null;
};

type ScheduleSqlRow = {
  id: string;
  fhinmei: string | null;
  fhincd: string | null;
  fseiban: string | null;
  product_no: string | null;
  occurredAt: Date;
  listed: boolean;
};

function buildDisplayName(row: {
  fhinmei: string | null;
  fhincd: string | null;
  productNo: string | null;
}): string {
  const mei = (row.fhinmei ?? '').trim();
  if (mei.length > 0) return mei;
  const cd = (row.fhincd ?? '').trim();
  if (cd.length > 0) return cd;
  const pn = (row.productNo ?? '').trim();
  if (pn.length > 0) return pn;
  return '（名称不明）';
}

/** 1 トークン分の OR 条件（FHINMEI / FHINCD のいずれかに部分一致・促音は DB 側もツ比較） */
function buildBranchStateWhereClauseForTokenGroup(terms: string[]): Prisma.Sql {
  const fhinmeiComparable = wrapJsonTextFieldForPartSearchComparable(
    Prisma.sql`COALESCE("scheduleSnapshot"->>'FHINMEI','')`
  );
  const fhincdComparable = wrapJsonTextFieldForPartSearchComparable(
    Prisma.sql`COALESCE("scheduleSnapshot"->>'FHINCD','')`
  );
  const parts = terms.flatMap((t) => {
    const variants = partSearchTermVariantsForIlike(t);
    return variants.map((v) => {
      const pattern = `%${escapeForIlike(v)}%`;
      return Prisma.sql`(${fhinmeiComparable} ILIKE ${pattern} ESCAPE '\\' OR ${fhincdComparable} ILIKE ${pattern} ESCAPE '\\')`;
    });
  });
  return Prisma.sql`(${Prisma.join(parts, ' OR ')})`;
}

function buildBranchStateWhereClause(tokenGroups: string[][]): Prisma.Sql {
  const groups = tokenGroups.map((g) => buildBranchStateWhereClauseForTokenGroup(g));
  return Prisma.sql`(${Prisma.join(groups, ' AND ')})`;
}

function buildRowDataWhereClauseForTokenGroup(terms: string[]): Prisma.Sql {
  const fhinmeiComparable = wrapJsonTextFieldForPartSearchComparable(
    Prisma.sql`COALESCE(r."rowData"->>'FHINMEI','')`
  );
  const fhincdComparable = wrapJsonTextFieldForPartSearchComparable(
    Prisma.sql`COALESCE(r."rowData"->>'FHINCD','')`
  );
  const parts = terms.flatMap((t) => {
    const variants = partSearchTermVariantsForIlike(t);
    return variants.map((v) => {
      const pattern = `%${escapeForIlike(v)}%`;
      return Prisma.sql`(${fhinmeiComparable} ILIKE ${pattern} ESCAPE '\\' OR ${fhincdComparable} ILIKE ${pattern} ESCAPE '\\')`;
    });
  });
  return Prisma.sql`(${Prisma.join(parts, ' OR ')})`;
}

function buildRowDataWhereClause(tokenGroups: string[][]): Prisma.Sql {
  const groups = tokenGroups.map((g) => buildRowDataWhereClauseForTokenGroup(g));
  return Prisma.sql`(${Prisma.join(groups, ' AND ')})`;
}

function buildExcludedRowIdsClause(excludedIds: string[]): Prisma.Sql {
  if (excludedIds.length === 0) {
    return Prisma.empty;
  }
  return Prisma.sql` AND r."id" NOT IN (${Prisma.join(
    excludedIds.map((id) => Prisma.sql`${id}`)
  )})`;
}

function buildFseibanInClauseForBranchState(fseibans: Set<string>): Prisma.Sql {
  const list = [...fseibans];
  if (list.length === 0) {
    return Prisma.empty;
  }
  return Prisma.sql` AND COALESCE("scheduleSnapshot"->>'FSEIBAN','') IN (${Prisma.join(
    list.map((v) => Prisma.sql`${v}`),
    ','
  )})`;
}

function buildFseibanInClauseForRowAlias(fseibans: Set<string>): Prisma.Sql {
  const list = [...fseibans];
  if (list.length === 0) {
    return Prisma.empty;
  }
  return Prisma.sql` AND COALESCE(r."rowData"->>'FSEIBAN','') IN (${Prisma.join(
    list.map((v) => Prisma.sql`${v}`),
    ','
  )})`;
}

export async function suggestPartPlacementSearch(params: {
  q: string;
  machineName?: string | null;
}): Promise<PartPlacementSearchSuggestResult> {
  const partNormalized = normalizePartSearchQuery(params.q);
  const machinePartRaw = (params.machineName ?? '').trim();

  let machineFseibanFilter: Set<string> | null = null;
  if (machinePartRaw.length > 0) {
    machineFseibanFilter = await resolveFseibansMatchingMachineNameQuery(machinePartRaw);
    if (machineFseibanFilter.size === 0) {
      return { currentPlacements: [], scheduleCandidates: [] };
    }
  }

  const hasPartQuery = partNormalized.length > 0;
  if (!hasPartQuery && !machineFseibanFilter) {
    return { currentPlacements: [], scheduleCandidates: [] };
  }

  let tokenGroups: string[][] = [];
  let aliasMatchedBy: string | null = null;
  if (hasPartQuery) {
    const built = buildTokenGroupsForSearch(partNormalized);
    tokenGroups = built.tokenGroups;
    aliasMatchedBy = built.aliasMatchedBy;
    if (tokenGroups.length === 0) {
      return { currentPlacements: [], scheduleCandidates: [] };
    }
  }

  const branchWhere = hasPartQuery
    ? buildBranchStateWhereClause(tokenGroups)
    : Prisma.sql`TRUE`;
  const machineBranchClause = machineFseibanFilter ? buildFseibanInClauseForBranchState(machineFseibanFilter) : Prisma.empty;

  const placementRows = await prisma.$queryRaw<BranchStateSqlRow[]>`
    SELECT
      "id",
      "manufacturingOrderBarcodeRaw",
      "slip_kind" AS "slipKind",
      "scheduleSnapshot",
      "branchNo",
      "shelfCodeRaw",
      "csvDashboardRowId",
      COALESCE("scheduleSnapshot"->>'FHINMEI','') AS fhinmei,
      COALESCE("scheduleSnapshot"->>'FHINCD','') AS fhincd,
      COALESCE("scheduleSnapshot"->>'FSEIBAN','') AS fseiban,
      COALESCE("scheduleSnapshot"->>'ProductNo','') AS product_no
    FROM "OrderPlacementBranchState"
    WHERE ${branchWhere}${machineBranchClause}
    ORDER BY "updatedAt" DESC
  `;

  const currentRows = (await filterActivePlacements(placementRows)).slice(0, CURRENT_LIMIT);

  const excludedScheduleRowIds = currentRows
    .map((r) => r.csvDashboardRowId)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);

  const rowWhere = hasPartQuery ? buildRowDataWhereClause(tokenGroups) : Prisma.sql`TRUE`;
  const excludedClause = buildExcludedRowIdsClause(excludedScheduleRowIds);
  const winner = buildMaxProductNoWinnerCondition('r');
  const machineRowClause = machineFseibanFilter ? buildFseibanInClauseForRowAlias(machineFseibanFilter) : Prisma.empty;

  const { cutoff } = await readScheduleRowPresence();
  const listed = buildScheduleRowPresenceValue(Prisma.sql`r."dataHash"`, cutoff);
  const scheduleRowsSql = (condition: Prisma.Sql, limit: number) => Prisma.sql`
    SELECT
      r."id",
      r."rowData"->>'FHINMEI' AS fhinmei,
      r."rowData"->>'FHINCD' AS fhincd,
      r."rowData"->>'FSEIBAN' AS fseiban,
      COALESCE(r."rowData"->>'ProductNo','') AS product_no,
      r."occurredAt",
      ${listed} AS listed
    FROM "CsvDashboardRow" r
    WHERE r."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
      AND ${winner}
      AND (${rowWhere})
      ${excludedClause}${machineRowClause}
      AND ${condition}
    ORDER BY r."occurredAt" DESC
    LIMIT ${limit}
  `;
  // 中身が同じ行は取り込みで書き直されず occurredAt が古いままなので、新しい順だけだと生産日程から消えた注文が先に来る。
  // 今も載っている注文を先に出す。件数で切れたときは、その続きから載っている注文だけを足す。
  const newest = await prisma.$queryRaw<ScheduleSqlRow[]>(scheduleRowsSql(Prisma.sql`TRUE`, SCHEDULE_LIMIT));
  const dropped = newest.filter((row) => !row.listed);
  const last = newest.at(-1);
  const older =
    last && newest.length === SCHEDULE_LIMIT && dropped.length > 0
      ? // 続きの検索は短く、JIT の準備のほうが長くかかる。
        await readWithoutJit(prisma, (tx) =>
          tx.$queryRaw<ScheduleSqlRow[]>(
            scheduleRowsSql(
              Prisma.sql`r."occurredAt" <= ${last.occurredAt}${buildExcludedRowIdsClause(newest.map((row) => row.id))} AND ${listed}`,
              dropped.length
            )
          )
        )
      : [];
  const scheduleRows = [...newest.filter((row) => row.listed), ...older, ...dropped].slice(0, SCHEDULE_LIMIT);

  const aliasLabel = aliasMatchedBy;
  // 表示ラベルは比較用の畳み込み（濁点・長音の吸収）前の表記を使う。
  const partLabel = params.q.normalize('NFKC').trim();
  const matchedQueryLabel =
    machinePartRaw.length > 0
      ? hasPartQuery
        ? `${partLabel} ${machinePartRaw}`
        : machinePartRaw
      : partLabel;

  const currentPlacements: PartPlacementSearchHitDto[] = currentRows.map((row) => {
    const productNo = row.product_no;
    return {
      matchSource: 'current',
      displayName: buildDisplayName({
        fhinmei: row.fhinmei,
        fhincd: row.fhincd,
        productNo
      }),
      matchedQuery: matchedQueryLabel,
      aliasMatchedBy: aliasLabel,
      shelfCodeRaw: row.shelfCodeRaw,
      manufacturingOrderBarcodeRaw: row.manufacturingOrderBarcodeRaw,
      branchNo: row.branchNo,
      branchStateId: row.id,
      csvDashboardRowId: row.csvDashboardRowId,
      fhincd: row.fhincd,
      fhinmei: row.fhinmei,
      fseiban: row.fseiban,
      productNo
    };
  });

  const scheduleCandidates: PartPlacementSearchHitDto[] = scheduleRows.map((row) => {
    const productNo = row.product_no;
    const mo = (productNo ?? '').trim();
    return {
      matchSource: 'schedule',
      displayName: buildDisplayName({
        fhinmei: row.fhinmei,
        fhincd: row.fhincd,
        productNo
      }),
      matchedQuery: matchedQueryLabel,
      aliasMatchedBy: aliasLabel,
      shelfCodeRaw: null,
      manufacturingOrderBarcodeRaw: mo.length > 0 ? mo : null,
      branchNo: null,
      branchStateId: null,
      csvDashboardRowId: row.id,
      fhincd: row.fhincd,
      fhinmei: row.fhinmei,
      fseiban: row.fseiban,
      productNo
    };
  });

  return { currentPlacements, scheduleCandidates };
}
