import { env } from '../../../config/env.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../production-schedule/constants.js';
import { buildLeaderboardPartFooterChipLookupKey } from '../../production-schedule/leaderboard/leaderboard-part-footer-chip-key.js';
import { buildLeaderboardFooterChipsByPartKeyForScheduleRows } from '../../production-schedule/leaderboard/leaderboard-part-footer-processes.service.js';
import { materializeProcessChangeResidualStrongEvidence } from '../../production-schedule/leaderboard/leaderboard-process-change-residual.materialization.js';
import { readLeaderboardShellSnapshotGenerationTokenDetails } from '../../production-schedule/leaderboard/leaderboard-shell-snapshot-generation.js';
import { createInMemoryLeaderboardShellSnapshotStore } from '../../production-schedule/leaderboard/leaderboard-shell-snapshot.store.js';
import { resolveLeaderboardBoardShellResourceTotalFromShell } from '../../production-schedule/leaderboard/resolve-leaderboard-board-shell-resource-total.js';
import { enrichProductionScheduleRowsWithResolvedMachineName } from '../../production-schedule/production-schedule-machine-name-enrichment.service.js';
import {
  countProductionScheduleDashboardVisibleRowsFromListFilters,
  listLeaderboardShellProductionScheduleRows,
  type ProductionScheduleRow,
} from '../../production-schedule/production-schedule-query.service.js';
import { getResourceNameMapByResourceCds } from '../../production-schedule/resource-master.service.js';
import { buildProductionScheduleDashboardBaseWhereWithCorrelatedMaxProductNoWinner } from '../../production-schedule/row-resolver/index.js';
import {
  normalizeConfiguredResourceCds,
  normalizeLeaderBoardRowsForSignage,
  toLeaderOrderRowSvgModels,
  type SignageLeaderBoardRow,
} from './leader-board-pure.js';
import { maxLeaderOrderCardRows } from './leader-order-cards-svg-card.js';
import { resolveSignageLeaderOrderQueryKeys } from './resolve-signage-leader-order-location.js';

export type LeaderOrderCardViewModel = {
  resourceCd: string;
  resourceJapaneseNames: string;
  total: number;
  rows: ReturnType<typeof toLeaderOrderRowSvgModels>;
};

function buildPartKeyForFooter(row: SignageLeaderBoardRow): string {
  return buildLeaderboardPartFooterChipLookupKey({
    seibanJoinKey: row.seibanJoinKey,
    productNo: row.productNo,
    fhincd: row.fhincd,
  });
}

/**
 * 設定順の資源CDごとに、キオスク順位ボード相当の行を集めて閲覧用モデルへ変換する。
 */
export async function buildLeaderOrderCardViewModels(options: {
  deviceScopeKey: string;
  resourceCds: string[];
}): Promise<LeaderOrderCardViewModel[]> {
  const ordered = normalizeConfiguredResourceCds(options.resourceCds);
  if (ordered.length === 0) {
    return [];
  }

  const { locationKey, siteKey } = await resolveSignageLeaderOrderQueryKeys(options.deviceScopeKey);

  const pageSize = maxLeaderOrderCardRows(env.SIGNAGE_RENDER_WIDTH, env.SIGNAGE_RENDER_HEIGHT);
  const initial = await readLeaderboardShellSnapshotGenerationTokenDetails();
  const { keys, rawMailRowsRevision } = await materializeProcessChangeResidualStrongEvidence({
    fkojunstStatusMailRowsRevision: initial.fkojunstStatusMailRowsRevision,
  });
  const { generationToken } = rawMailRowsRevision === initial.fkojunstStatusMailRowsRevision
    ? initial
    : await readLeaderboardShellSnapshotGenerationTokenDetails({ fkojunstStatusMailRowsRevision: rawMailRowsRevision });
  const snapshotStore = createInMemoryLeaderboardShellSnapshotStore({ defaultTtlMs: 60_000 });
  const leaderboardMaterializedBaseWhere =
    buildProductionScheduleDashboardBaseWhereWithCorrelatedMaxProductNoWinner(PRODUCTION_SCHEDULE_DASHBOARD_ID);
  const totals = new Map<string, number>();
  const rawRows: ProductionScheduleRow[] = [];

  // 通常の leaderboard 一覧は手動順位の全件を返すため、上限のある初回 shell を資源ごとに直列で読む。
  for (const cd of ordered) {
    const filters = {
      queryText: '',
      productNos: [],
      assignedOnlyCds: [],
      resourceCds: [cd],
      hasNoteOnly: false,
      hasDueDateOnly: false,
      allowResourceOnly: true,
      locationKey,
      siteKey,
      dueSource: 'scaw' as const,
      completionFilter: 'incomplete' as const,
      processChangeResidualMode: 'normal' as const,
      processChangeResidualStrongEvidenceKeys: keys,
    };
    const shell = await listLeaderboardShellProductionScheduleRows(
      { ...filters, page: 1, pageSize },
      { snapshotStore, generationToken, leaderboardWinnerBaseStrategy: 'correlated' }
    );
    const total = resolveLeaderboardBoardShellResourceTotalFromShell(shell) ??
      await countProductionScheduleDashboardVisibleRowsFromListFilters(filters, { leaderboardMaterializedBaseWhere });
    totals.set(cd, total);
    rawRows.push(...shell.rows);
  }

  const enriched = await enrichProductionScheduleRowsWithResolvedMachineName(rawRows);
  const incompleteRows = normalizeLeaderBoardRowsForSignage(enriched);
  const footerChipsByPartKey = await buildLeaderboardFooterChipsByPartKeyForScheduleRows({
    rows: enriched,
    locationKey,
    siteKey,
    preferredDisplayRowIds: incompleteRows.map((r) => r.id),
  });

  const byCd = new Map<string, SignageLeaderBoardRow[]>();
  for (const row of incompleteRows) {
    const list = byCd.get(row.resourceCd);
    if (list) {
      list.push(row);
    } else {
      byCd.set(row.resourceCd, [row]);
    }
  }

  const nameMap = await getResourceNameMapByResourceCds(ordered);

  return ordered.map((cd) => {
    const list = byCd.get(cd) ?? [];
    const names = nameMap[cd];
    const resourceJapaneseNames = Array.isArray(names)
      ? names.map((n) => String(n).trim()).filter((n) => n.length > 0).join(' · ')
      : '';
    return {
      resourceCd: cd,
      resourceJapaneseNames,
      total: totals.get(cd) ?? 0,
      rows: toLeaderOrderRowSvgModels(list, footerChipsByPartKey, buildPartKeyForFooter),
    };
  });
}
