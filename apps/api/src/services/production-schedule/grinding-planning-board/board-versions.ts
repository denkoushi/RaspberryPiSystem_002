import { createHash } from 'node:crypto';
import type {
  GrindingPlanningBoardChangesRequest as Request, GrindingPlanningBoardChangesResponse as Response,
  GrindingPlanningBoardFields, GrindingPlanningBoardItem as Item
} from '@raspi-system/shared-types';
import { addPlanningBoardVersion, planningBoardChunkKey } from '@raspi-system/shared-types';
import { sha256Hex } from '../../../lib/sha256.js';

export const chunkCount = 256;
// A bar in a finished payload is never edited; a change replaces the object, so its hash can be kept with it.
const itemVersions = new WeakMap<Item, { own: string; extra: string; version: number }>();
export const digest = (value: string) => createHash('sha256').update(value).digest('base64url').slice(0, 8);

export const chunkIndex = (key: string) => parseInt(sha256Hex(key).slice(0, 8), 16) % chunkCount;

export function addItem(sum: number, item: Item, fields: Partial<Item>) {
  const extra = JSON.stringify(fields);
  let cached = itemVersions.get(item);
  if (cached?.extra !== extra) {
    // Hash both together: separate sums would miss two rows of a chunk trading their page fields.
    const own = cached?.own ?? digest(JSON.stringify(item));
    cached = { own, extra, version: createHash('sha256').update(own).update(extra).digest().readUIntBE(0, 6) };
    itemVersions.set(item, cached);
  }
  return addPlanningBoardVersion(sum, cached.version);
}

export function boardFieldChanges(board: GrindingPlanningBoardFields, known: Request) {
  const fieldVersions: Record<string, string> = {};
  const fields: Response['fields'] = {};
  for (const [key, value] of Object.entries(board)) {
    if (key === 'items' || value === undefined) continue;
    const version = digest(JSON.stringify(value));
    fieldVersions[key] = version;
    if (known.fieldVersions?.[key] !== version) Object.assign(fields, { [key]: value });
  }
  return { fieldVersions, fields };
}

export function pageVersions(page: Item[], additions: Partial<Item>[], board?: GrindingPlanningBoardFields) {
  const parts = new Map<number, { index: number; sum: number; fseibans: string[] }>();
  const indices = new Map<string, number>();
  page.forEach((item, i) => {
    const key = planningBoardChunkKey(item);
    const index = indices.get(key) ?? chunkIndex(key);
    const part = parts.get(index) ?? { index, sum: 0, fseibans: [] as string[] };
    if (!indices.has(key)) part.fseibans.push(key);
    indices.set(key, index);
    part.sum = addItem(part.sum, item, additions[i]!);
    parts.set(index, part);
  });
  return { chunkCount, parts: [...parts.values()],
    ...(board && { fieldVersions: boardFieldChanges(board, {}).fieldVersions }) };
}
