import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

import { resolveLocationScopeContext } from '../../lib/location-scope-resolver.js';
import { prisma } from '../../lib/prisma.js';
import { isGrindingScanSiteKey } from '../mobile-placement/haizen-edge-device.policy.js';
import { getGrindingPlanningBoard } from '../production-schedule/grinding-planning-board.service.js';

/**
 * 研削の予定と「着いている部品」を、研削の計画ボードの画面と同じ読み取りから短い文にする。
 * 新しい SQL は書かない。拠点は質問した端末の拠点だけを使い、端末の画面より多くは見せない。
 */
export type GrindingBoardItemView = Pick<GrindingPlanningBoardItem,
  'fseiban' | 'fhinmei' | 'fhincd' | 'effectiveResourceCd' | 'isCompleted' | 'arrived'>;

export type GrindingAnswerDeps = {
  siteKeyForDevice?: (clientDeviceId: string) => Promise<string | null>;
  readBoardItems?: (siteKey: string) => Promise<ReadonlyArray<GrindingBoardItemView> | null>;
};

const MACHINES_SPOKEN = 4;
const ARRIVED_SPOKEN = 3;
const BOARD_PAGE_SIZE = 640;
const MAX_BOARD_PAGES = 20;

async function defaultSiteKeyForDevice(clientDeviceId: string): Promise<string | null> {
  const device = await prisma.clientDevice.findUnique({ where: { id: clientDeviceId } });
  if (!device) return null;
  const siteKey = device.siteKey?.trim() ? resolveLocationScopeContext(device).siteKey : null;
  return siteKey && isGrindingScanSiteKey(siteKey) ? siteKey : null;
}

/** null when the board could not be read whole (too many pages, or the snapshot changed between pages). */
async function defaultReadBoardItems(siteKey: string): Promise<ReadonlyArray<GrindingBoardItemView> | null> {
  const items: GrindingBoardItemView[] = [];
  let cursor = 0;
  let snapshotId: string | undefined;
  // Follow every page of the same snapshot, as the web board does, so totals and arrivals are complete.
  for (let page = 0; page < MAX_BOARD_PAGES; page += 1) {
    const board = await getGrindingPlanningBoard({
      siteKey, category: 'grinding', view: 'resource', completionFilter: 'incomplete', includeLoad: false,
      pageSize: BOARD_PAGE_SIZE, cursor, snapshotId
    });
    if (snapshotId && board.snapshotId !== snapshotId) return null;
    items.push(...board.items);
    if (!board.nextCursor) return items;
    cursor = Number(board.nextCursor);
    snapshotId = board.snapshotId;
  }
  return null;
}

function partLabel(item: GrindingBoardItemView): string {
  const name = item.fhinmei?.trim() || item.fhincd;
  return `${name}(製番${item.fseiban})`;
}

export type GrindingAnswer = { message: string; itemCount: number };

export class BusinessHermesGrindingAnswer {
  constructor(private readonly deps: GrindingAnswerDeps = {}) {}

  /** null は「この端末の拠点が分からない」。呼び出し側は今の経路へ戻す。 */
  async answer(kind: 'grinding_schedule' | 'grinding_arrived', clientDeviceId: string | undefined, restatement: string): Promise<GrindingAnswer | null> {
    if (!clientDeviceId) return null;
    const siteKey = await (this.deps.siteKeyForDevice ?? defaultSiteKeyForDevice)(clientDeviceId);
    if (!siteKey) return null;
    const items = await (this.deps.readBoardItems ?? defaultReadBoardItems)(siteKey);
    if (!items) return null;
    const open = items.filter((item) => !item.isCompleted);
    const lead = `${restatement.replace(/[。.]$/u, '')}ですね。`;
    if (kind === 'grinding_arrived') {
      const arrived = open.filter((item) => item.arrived === true);
      if (arrived.length === 0) return { message: `${lead}研削に着いていて未完了の部品はありません。`, itemCount: 0 };
      const named = arrived.slice(0, ARRIVED_SPOKEN).map(partLabel).join('、');
      const rest = arrived.length > ARRIVED_SPOKEN ? `ほか${arrived.length - ARRIVED_SPOKEN}件` : '';
      return { message: `${lead}研削に着いている未完了の部品は${arrived.length}件です。計画ボードの順に、${named}${rest ? `、${rest}` : ''}です。`, itemCount: arrived.length };
    }
    // The board has no calendar day; speak its current order per machine instead of inventing "today".
    const firstByMachine = new Map<string, GrindingBoardItemView>();
    for (const item of open) {
      const machine = item.effectiveResourceCd?.trim();
      if (machine && !firstByMachine.has(machine)) firstByMachine.set(machine, item);
    }
    if (firstByMachine.size === 0) return { message: `${lead}研削の計画ボードに未完了の部品はありません。`, itemCount: 0 };
    const spoken = [...firstByMachine.entries()].slice(0, MACHINES_SPOKEN)
      .map(([machine, item]) => `${machine}は${partLabel(item)}`).join('、');
    const rest = firstByMachine.size > MACHINES_SPOKEN ? `ほか${firstByMachine.size - MACHINES_SPOKEN}台` : '';
    return { message: `${lead}研削の計画ボードで次に並んでいるのは、${spoken}${rest ? `、${rest}` : ''}です。未完了は全部で${open.length}件です。`, itemCount: open.length };
  }
}
