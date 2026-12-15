import { getPartShelfHistory, getMobilePlacementRegisteredShelves, getMobilePlacementShelfMachines } from '../../api/client';

import { canUseMobileNetwork, mobileRequest } from './connectivity';

type Shelves = Awaited<ReturnType<typeof getMobilePlacementRegisteredShelves>>;
type Machines = Awaited<ReturnType<typeof getMobilePlacementShelfMachines>>;

const HISTORY_KEY = 'mobile-placement-part-shelf-history-v1';
const SHELVES_KEY = 'mobile-placement-registered-shelves-v1';
const MACHINES_KEY = 'mobile-placement-shelf-machines-v1';
const savedAtKey = (key: string) => `${key}-saved-at`;

function readCache<T>(key: string, valid: (value: unknown) => value is T): T | undefined {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (valid(value)) return value;
  } catch { /* Storage can be unavailable or contain an incomplete value. */ }
}

const validShelves = (value: unknown): value is Shelves => Boolean(value && typeof value === 'object' && 'shelves' in value && Array.isArray(value.shelves) &&
    value.shelves.every((shelf: unknown) => shelf && typeof shelf === 'object' && 'shelfCodeRaw' in shelf && typeof shelf.shelfCodeRaw === 'string' &&
      'isStructured' in shelf && typeof shelf.isStructured === 'boolean' &&
      (!('resourceCds' in shelf) || (Array.isArray(shelf.resourceCds) && shelf.resourceCds.every((cd: unknown) => typeof cd === 'string')))));

const validMachines = (value: unknown): value is Machines => Boolean(value && typeof value === 'object' && 'machines' in value && Array.isArray(value.machines) &&
    value.machines.every((name: unknown) => typeof name === 'string') && 'landmarks' in value && Array.isArray(value.landmarks) &&
    value.landmarks.every((name: unknown) => typeof name === 'string'));

type HistoryResponse = Awaited<ReturnType<typeof getPartShelfHistory>>;
function validHistory(value: unknown): value is HistoryResponse {
  if (!value || typeof value !== 'object' || !('history' in value) || !value.history ||
      typeof value.history !== 'object' || Array.isArray(value.history)) return false;
  return Object.values(value.history).every((rows) => Array.isArray(rows) && rows.every((row) =>
    typeof row?.shelfCodeRaw === 'string' && Number.isInteger(row.count) && row.count > 0 &&
    typeof row.lastPlacedAt === 'string' && Number.isFinite(Date.parse(row.lastPlacedAt))));
}

export const readCachedPartShelfHistory = () => readCache(HISTORY_KEY, validHistory);
export const getCachedPartShelfHistory = () =>
  withShelfCache(HISTORY_KEY, getPartShelfHistory, readCachedPartShelfHistory(), true);

export const readCachedRegisteredShelves = () => readCache(SHELVES_KEY, validShelves);
export const readRegisteredShelvesSavedAt = () => readCache(savedAtKey(SHELVES_KEY), (value): value is number => typeof value === 'number');
export const readCachedShelfMachines = () => readCache(MACHINES_KEY, validMachines);

async function withShelfCache<T>(key: string, fetch: () => Promise<T>, cached: T | undefined, refresh: boolean): Promise<T> {
  if (!canUseMobileNetwork()) {
    if (cached !== undefined) return cached;
    throw new Error('Shelf list unavailable offline');
  }
  const update = async () => {
    const value = await mobileRequest(fetch);
    try { localStorage.setItem(key, JSON.stringify(value)); localStorage.setItem(savedAtKey(key), String(Date.now())); } catch { /* Keep the live result if storage is full. */ }
    return value;
  };
  if (cached !== undefined && !refresh) {
    void update().catch(() => {});
    return cached;
  }
  try {
    return await update();
  } catch (error) {
    if (cached !== undefined) return cached;
    throw error;
  }
}

// Query observers display initialData immediately and await refresh to update the screen.
export const getCachedRegisteredShelves = ({ refresh = false } = {}) =>
  withShelfCache(SHELVES_KEY, getMobilePlacementRegisteredShelves, readCachedRegisteredShelves(), refresh);
export const getCachedShelfMachines = ({ refresh = false } = {}) =>
  withShelfCache(MACHINES_KEY, getMobilePlacementShelfMachines, readCachedShelfMachines(), refresh);

export function refreshRegisteredShelvesAfterAssignment(current: Shelves, resourceCd: string, shelfCodes: string[]) {
  // Retain the confirmed assignment if the connection drops between the PUT and refresh.
  const fallback = { shelves: current.shelves.map((shelf) => {
    const codes = (shelf.resourceCds ?? []).filter((code) => code !== resourceCd);
    if (shelfCodes.includes(shelf.shelfCodeRaw)) codes.push(resourceCd);
    return { ...shelf, resourceCds: codes };
  }) };
  try { localStorage.setItem(SHELVES_KEY, JSON.stringify(fallback)); } catch { /* Keep the live result if storage is full. */ }
  return withShelfCache(SHELVES_KEY, getMobilePlacementRegisteredShelves, fallback, true);
}

export function refreshRegisteredShelvesAfterOrder(current: Shelves, shelfCodes: string[]) {
  // Retain the confirmed order if the connection drops between the PUT and refresh.
  const order = new Map(shelfCodes.map((code, index) => [code, index]));
  const fallback = { shelves: current.shelves.map((shelf) => ({ ...shelf, sortOrder: order.get(shelf.shelfCodeRaw) ?? null })) };
  try { localStorage.setItem(SHELVES_KEY, JSON.stringify(fallback)); } catch { /* Keep the live result if storage is full. */ }
  return withShelfCache(SHELVES_KEY, getMobilePlacementRegisteredShelves, fallback, true);
}
