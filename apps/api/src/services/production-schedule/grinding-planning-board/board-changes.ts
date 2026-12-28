import { Readable } from 'node:stream';
import type {
  GrindingPlanningBoardChangesRequest as Request, GrindingPlanningBoardChangesResponse as Response,
  GrindingPlanningBoardFields, GrindingPlanningBoardItem as Item
} from '@raspi-system/shared-types';
import { planningBoardChunkKey } from '@raspi-system/shared-types';
import { createGrindingPlanningBoardPerformance } from '../grinding-planning-board-performance.js';
import { addItem, boardFieldChanges, chunkCount, chunkIndex, digest } from './board-versions.js';
import { readBoardForChanges, type PlanningPayloadRequest } from './read.js';
import { MAX_PAGE_SIZE } from './shared.js';

export async function boardChanges(orderedItems: Item[], board: GrindingPlanningBoardFields,
  readFields: (page: Item[]) => Promise<Partial<Item>[]>, known: Request): Promise<Response> {
  const groups = Array.from({ length: chunkCount }, (_, index) => ({ index, items: [] as Item[] }));
  const indices = new Map<string, number>();
  for (const item of orderedItems) {
    const key = planningBoardChunkKey(item);
    const index = indices.get(key) ?? chunkIndex(key);
    indices.set(key, index);
    groups[index]!.items.push(item);
  }

  const versions: string[] = [];
  const chunks: Response['chunks'] = [];
  const previous = known.chunkVersions?.length === chunkCount ? known.chunkVersions : [];
  // Terminals drop a request after 15 s and cannot tell beforehand how much changed, so an answer is always limited.
  const maxItems = known.maxItems ?? MAX_PAGE_SIZE;
  let sent = 0;
  let complete = true;
  // Once a chunk has to wait for the next request, the rest need not be read: that request compares them again.
  for (let start = 0; start < chunkCount && complete;) {
    let end = start;
    const page: Item[] = [];
    while (end < chunkCount && (!page.length || page.length + groups[end]!.items.length <= MAX_PAGE_SIZE)) {
      for (const item of groups[end++]!.items) page.push(item);
    }
    const additions = page.length ? await readFields(page) : [];
    let offset = 0;
    for (const { index, items } of groups.slice(start, end)) {
      const extra = additions.slice(offset, offset + items.length);
      offset += items.length;
      const version = items.length
        ? String(items.reduce((sum, item, i) => addItem(sum, item, extra[i]!), 0)) : '';
      versions.push(version);
      if (version === (previous[index] ?? '')) continue;
      if (sent >= maxItems) {
        complete = false;
        break;
      }
      chunks.push({ index, version, items: items.map((item, i) => ({ ...item, ...extra[i] })) });
      sent += items.length;
    }
    start = end;
  }

  const { fieldVersions, fields } = boardFieldChanges(board, known);
  return { siteKey: board.siteKey, category: board.category, chunkCount, chunks, fieldVersions, fields, complete,
    ...(complete ? { version: digest(JSON.stringify([versions, fieldVersions])) } : {}) };
}

export async function getBoardChanges(params: PlanningPayloadRequest, known: Request) {
  const perf = createGrindingPlanningBoardPerformance('grinding-planning-board/changes');
  const { orderedItems, fields, readFields } = await readBoardForChanges(params, perf);
  const result = await boardChanges(orderedItems, fields, readFields, known);
  perf.flush({ itemCount: orderedItems.length, chunkCount: result.chunks.length,
    returnedItemCount: result.chunks.reduce((sum, chunk) => sum + chunk.items.length, 0), complete: result.complete });
  return result;
}

export function changesStream({ siteKey, category, chunkCount, chunks, ...tail }: Response) {
  return Readable.from((function* () {
    yield JSON.stringify({ siteKey, category, chunkCount }).slice(0, -1) + ',"chunks":[';
    for (const [i, chunk] of chunks.entries()) yield (i ? ',' : '') + JSON.stringify(chunk);
    yield '],' + JSON.stringify(tail).slice(1);
  })(), { objectMode: false });
}
