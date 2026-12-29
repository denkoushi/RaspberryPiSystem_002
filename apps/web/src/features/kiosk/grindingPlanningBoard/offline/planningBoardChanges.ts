import { addPlanningBoardVersion, compareNullableIsoDate, GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE, PLANNING_BOARD_VERSION_LIMIT, planningBoardChunkKey, planningBoardRankBand } from '@raspi-system/shared-types';

import { getResolvedClientKey } from '../../../../api/client';
import { comparePlanningBoardItemPosition, compareProcessOrder, resolveGrindingPlanningBoardSortDueDate } from '../sortGrindingPlanningBoardItems';
import { internPlanningBoardItem } from '../usePlanningBoardQueryData';

import type { KioskGrindingPlanningBoardQuery as Query } from '../../../../api/client';
import type {
  GrindingPlanningBoardChangesRequest as Request, GrindingPlanningBoardChangesResponse as Changes,
  GrindingPlanningBoardFields as Fields, GrindingPlanningBoardItem as Item, GrindingPlanningBoardResponse as Board
} from '@raspi-system/shared-types';

export const MAX_SAVED_PLANNING_BOARD_SCOPES = 8;
export class StaleBoardRead extends Error {}
export const supportsBoardChanges = ({ completionFilter, includeMountedSeibans, fseibans }: Pick<Query, 'completionFilter' | 'includeMountedSeibans' | 'fseibans'>) =>
  completionFilter !== 'complete' && !includeMountedSeibans && !fseibans?.length;
export type SeibanGroups = ReadonlyMap<string, readonly Item[]>;
type Chunk = Changes['chunks'][number] & { groups: SeibanGroups };
type Saved = {
  board: Board; chunks: Chunk[]; fieldVersions: Changes['fieldVersions']; ids: Set<string>; compare: ReturnType<typeof resourceOrder>;
};

const versionsByBoard = new WeakMap<Board, Pick<Saved, 'chunks' | 'fieldVersions'>>();
export const boardVersions = (board: Board) => versionsByBoard.get(board);

function remember(board: Board, chunks: Chunk[], fieldVersions: Changes['fieldVersions']) {
  versionsByBoard.set(board, { chunks, fieldVersions });
  if (!grouped.has(board.items)) grouped.set(board.items, { parts: chunks.map(chunk => chunk.groups) });
}

export function restoreChunks(board: Board, parts: Changes['chunks'], versions?: Changes['fieldVersions']) {
  let position = 0;
  for (const part of parts) part.items.forEach((row, index) => {
    const item = internPlanningBoardItem(row, board.category);
    part.items[index] = item;
    board.items[position++] = item;
  });
  if (versions) {
    board.items.sort(resourceOrder(board));
    remember(board, parts.map(part => ({ ...part, groups: group(part.items) })), versions);
  }
}

// View switches copy the board but keep its items. Join the small maps only on demand.
const grouped = new WeakMap<Item[], { parts: SeibanGroups[]; groups?: SeibanGroups }>();
export function planningBoardSeibanGroups(board: Board) {
  const entry = grouped.get(board.items);
  if (entry) return entry.groups ??= new Map(entry.parts.flatMap(part => [...part]));
}

function group(items: Item[], previous?: SeibanGroups): SeibanGroups {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const key = planningBoardChunkKey(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }
  const result = new Map<string, readonly Item[]>();
  for (const [key, rows] of groups) {
    const old = previous?.get(key);
    const members = new Set(rows);
    result.set(key, old && old.length === rows.length && old.every(row => members.has(row)) ? old : rows);
  }
  return result;
}

// GET uses the effective machine first and compares dates before unregistered names.
function resourceOrder({ registeredFseibans, processStates, resourceCategories }: Fields) {
  const ranks = (order: string[]) => new Map(order.map((id, i) => [id, i]));
  const merged = ranks(registeredFseibans);
  const processes = processStates && {
    grinding: ranks(processStates.grinding.registeredFseibans),
    cutting: ranks(processStates.cutting.registeredFseibans)
  };
  const last = Number.MAX_SAFE_INTEGER;
  return (a: Item, b: Item) => {
    const cd = a.effectiveResourceCd ?? '';
    const process = resourceCategories?.[cd];
    const order = (process && processes?.[process]) || merged;
    return cd.localeCompare(b.effectiveResourceCd ?? '') ||
      compareNullableIsoDate(planningBoardRankBand(a, true), planningBoardRankBand(b, true)) ||
      (a.alternateRank ?? last) - (b.alternateRank ?? last) ||
      (order.get(a.fseiban) ?? last) - (order.get(b.fseiban) ?? last) ||
      resolveGrindingPlanningBoardSortDueDate(a, 'alternate').localeCompare(resolveGrindingPlanningBoardSortDueDate(b, 'alternate')) ||
      a.fseiban.localeCompare(b.fseiban, 'ja') || a.productNo.localeCompare(b.productNo, 'ja') ||
      compareProcessOrder(a.processOrder, b.processOrder) || a.fhincd.localeCompare(b.fhincd, 'ja') ||
      comparePlanningBoardItemPosition(a, b);
  };
}

function sortChanged(fields: Fields, previous: Saved | undefined, removed: Set<Item>, added: Item[]) {
  const before = previous?.board;
  const orders = (f: Fields) => [f.registeredFseibans, f.processStates?.grinding.registeredFseibans,
    f.processStates?.cutting.registeredFseibans, f.resourceCategories];
  const old = before && orders(before);
  const reorder = old && orders(fields).some((value, i) => value !== old[i] && JSON.stringify(value) !== JSON.stringify(old[i]));
  const compare = previous && !reorder ? previous.compare : resourceOrder(fields);
  if (!before) return { items: added.sort(compare), compare };
  const source = before.items;
  if (reorder) return { items: source.filter(item => !removed.has(item)).concat(added).sort(compare), compare };
  if (!removed.size && !added.length) return { items: source, compare };
  // Locate edits in the old order, then copy each unchanged range once.
  const position = (item: Item) => {
    let low = 0, high = source.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (compare(source[mid]!, item) < 0) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  const edits = added.sort(compare).map(item => ({ index: position(item), item }));
  const drops = [...removed].map(item => {
    let index = position(item);
    if (source[index] !== item) index = source.indexOf(item);
    return index;
  }).sort((a, b) => a - b);
  if (drops[0]! < 0) return;
  const items: Item[] = [];
  let start = 0, drop = 0;
  const copy = (end: number) => {
    while (drop < drops.length && drops[drop]! < end) {
      const until = drops[drop++]!;
      while (start < until) items.push(source[start++]!);
      start++;
    }
    while (start < end) items.push(source[start++]!);
  };
  for (const { index, item } of edits) {
    copy(index);
    items.push(item);
  }
  copy(source.length);
  return { items, compare };
}

function changedRows(chunks: Chunk[], previous?: Saved) {
  const ids = previous?.ids ?? new Set<string>();
  const changed = chunks.filter(chunk => chunk !== previous?.chunks[chunk.index]);
  const removed = new Set(changed.flatMap(chunk => previous?.chunks[chunk.index]?.items ?? []));
  const deleted = new Set([...removed].map(item => item.itemId));
  const incoming = new Set<string>();
  const added: Item[] = [];
  // Check only the final state. A move can straddle two replies.
  for (const chunk of changed) for (const item of chunk.items) {
    if (incoming.has(item.itemId) || (ids.has(item.itemId) && !deleted.has(item.itemId))) return;
    incoming.add(item.itemId);
    if (!removed.delete(item)) added.push(item);
  }
  return { ids, deleted, incoming, removed, added };
}

export class PlanningBoardChanges {
  private sequence = 0;
  private identity?: ReturnType<typeof getResolvedClientKey>;
  private scopes = new Map<string, Saved>();
  private pending = new WeakMap<Board, () => void>();

  private device() {
    const identity = getResolvedClientKey();
    if (identity !== this.identity) {
      this.scopes.clear();
      this.identity = identity;
      this.sequence++;
    }
    return identity;
  }

  private retain(scope: string, next: Saved) {
    this.scopes.delete(scope);
    this.scopes.set(scope, next);
    if (this.scopes.size > MAX_SAVED_PLANNING_BOARD_SCOPES) this.scopes.delete(this.scopes.keys().next().value!);
  }

  hasScope(scope: string) {
    this.device();
    return this.scopes.has(scope);
  }

  seedPages(scope: string, board: Board, pages: Board['boardVersions'][]) {
    this.device();
    const next = this.fromPages(board, pages);
    if (!next) return false;
    remember(board, next.chunks, next.fieldVersions);
    this.retain(scope, next);
    return true;
  }

  private fromPages(board: Board, pages: Board['boardVersions'][]) {
    const first = pages[0];
    if (!first?.fieldVersions || !Number.isInteger(first.chunkCount) || first.chunkCount <= 0) return false;
    const chunks = Array.from({ length: first.chunkCount }, (_, index) => ({
      index, version: '', items: [] as Item[], groups: group([])
    }));
    const byKey = new Map<string, typeof chunks[number]>();
    for (const page of pages) {
      if (page?.chunkCount !== chunks.length) return false;
      for (const { index, sum, fseibans } of page.parts) {
        const chunk = chunks[index];
        if (!chunk || !Number.isSafeInteger(sum) || sum < 0 || sum >= PLANNING_BOARD_VERSION_LIMIT) return false;
        chunk.version = String(addPlanningBoardVersion(Number(chunk.version), sum));
        for (const key of fseibans) {
          if (byKey.has(key) && byKey.get(key) !== chunk) return false;
          byKey.set(key, chunk);
        }
      }
    }
    const ids = new Set<string>();
    for (const item of board.items) {
      const chunk = byKey.get(planningBoardChunkKey(item));
      if (!chunk || ids.has(item.itemId)) return false;
      ids.add(item.itemId);
      chunk.items.push(item);
    }
    for (const chunk of chunks) chunk.groups = group(chunk.items);
    if (chunks.reduce((count, chunk) => count + chunk.groups.size, 0) !== byKey.size) return false;
    return { board, chunks, fieldVersions: first.fieldVersions, ids, compare: resourceOrder(board) };
  }

  // A full refresh may still fail in another participant.
  commit(board: Board) {
    this.pending.get(board)?.();
    this.pending.delete(board);
  }

  async read(scope: string, request: (body: Request, current: () => boolean) => Promise<Changes>,
    confirmSite: (site: string) => void, active: () => boolean, seed?: () => Promise<Board | undefined>,
    readPages?: (current: () => boolean) => Promise<{ board: Board; pages: Board['boardVersions'][] } | undefined>) {
    const identity = this.device(), sequence = ++this.sequence;
    const current = () => this.device() === identity && this.sequence === sequence && active();
    if (seed && !this.scopes.has(scope)) {
      const board = await seed();
      if (!current()) throw new StaleBoardRead();
      const stored = board && boardVersions(board);
      if (board && stored) this.retain(scope, { board, ...stored, compare: resourceOrder(board),
        ids: new Set(board.items.map(row => row.itemId)) });
    }
    const saved = this.scopes.get(scope);
    // Without versions, every changes request makes the server read the whole board again. The pages share one read.
    if (!saved && readPages) {
      if (!current()) throw new StaleBoardRead();
      const read = await readPages(current).catch(error => {
        if (!current()) throw new StaleBoardRead();
        throw error;
      });
      if (!current()) throw new StaleBoardRead();
      const board = read && { ...read.board, nextCursor: null, snapshotId: crypto.randomUUID() };
      delete board?.boardVersions;
      const next = board && this.fromPages(board, read.pages);
      if (next) {
        confirmSite(board.siteKey);
        this.pending.set(board, () => {
          remember(board, next.chunks, next.fieldVersions);
          if (current()) this.retain(scope, next);
        });
        return board;
      }
    }
    let previous = saved;
    let chunks = saved?.chunks.slice();
    let versions = saved?.fieldVersions;
    let fields: Partial<Fields> = saved?.board ?? {};
    let retried = false;
    const restart = () => {
      if (retried) throw new Error('Inconsistent board changes');
      retried = true;
      previous = undefined;
      chunks = undefined;
      versions = undefined;
      fields = {};
    };
    for (;;) {
      const body: Request = { maxItems: GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE };
      if (chunks) {
        body.chunkVersions = chunks.map(chunk => chunk.version);
        body.fieldVersions = versions;
      }
      if (!current()) throw new StaleBoardRead();
      const response = await request(body, current).catch(error => {
        if (!current()) throw new StaleBoardRead();
        throw error;
      });
      if (!current()) throw new StaleBoardRead();
      const { siteKey, category, chunkCount, fieldVersions } = response;
      confirmSite(siteKey);
      if (chunks && (siteKey !== fields.siteKey || category !== fields.category)) {
        restart();
        continue;
      }
      if (chunks?.length !== chunkCount) {
        previous = undefined;
        chunks = Array.from({ length: chunkCount }, (_, index) => ({ index, version: '', items: [], groups: new Map() }));
      }
      const keys = Object.keys(fieldVersions) as (keyof Fields)[];
      fields = Object.fromEntries(keys.map(key => {
        const value = versions?.[key] === fieldVersions[key] ? fields[key] : response.fields[key];
        if (value === undefined) throw new Error('Missing board field');
        return [key, saved && saved.board.siteKey === siteKey && saved.board.category === category &&
          saved.fieldVersions[key] === fieldVersions[key] ? saved.board[key] : value];
      }));
      versions = fieldVersions;
      if (fields.siteKey !== siteKey || fields.category !== category || typeof fields.sourceRevision !== 'string' ||
        !Array.isArray(fields.registeredFseibans)) throw new Error('Invalid board fields');
      for (const chunk of response.chunks) {
        if (!Number.isInteger(chunk.index) || chunk.index < 0 || chunk.index >= chunkCount) throw new Error('Invalid chunk index');
        const old = previous?.chunks[chunk.index];
        const items = chunk.items.map(item => internPlanningBoardItem(item, category));
        chunks[chunk.index] = { ...chunk, items, groups: group(items, old?.groups) };
      }
      if (!response.complete) continue;
      const rows = changedRows(chunks, previous);
      const sorted = rows && sortChanged(fields as Fields, previous, rows.removed, rows.added);
      if (!rows || !sorted) {
        restart();
        continue;
      }
      const { items, compare } = sorted;
      const board: Board = { ...fields as Fields, items, nextCursor: null, snapshotId: crypto.randomUUID() };
      const next = { board, chunks, fieldVersions, ids: rows.ids, compare };
      this.pending.set(board, () => {
        remember(board, next.chunks, fieldVersions);
        // The full refresh may adopt this board after a newer read has started; that read keeps the versions it sent.
        if (!current()) return;
        for (const id of rows.deleted) rows.ids.delete(id);
        for (const id of rows.incoming) rows.ids.add(id);
        this.retain(scope, next);
      });
      return board;
    }
  }
}
