import { api, getResolvedClientKey } from '../../api/client';
import { raceWithTimeout } from '../../lib/raceWithTimeout';
import { mobileLocalDataStore as store } from '../mobile-placement/local-data/mobileLocalDataStore';

import { applySelfInspectionEntrySaveToSessionCache } from './mergeSelfInspectionSessionAfterEntrySave';

import type { SelfInspectionSessionDetailDto as Detail, SelfInspectionSessionsListDto as List, SelfInspectionLotEntryDto } from './types';
import type { getKioskEmployees, getKioskProductionSchedule, getKioskProductionScheduleResources } from '../../api/client';
import type { ProductionSchedulePlant } from '@raspi-system/shared-types';
import type { QueryClient, QueryKey } from '@tanstack/react-query';

export type TabletScope = { devicePartition: string; clientKey: string; plant: ProductionSchedulePlant };

type Sessions = { kind: 'list'; status: 'in_progress' | 'review_pending'; resourceCd?: string };
type Session = { kind: 'session'; id: string; inspector: boolean; entryIndex: number };
type Employees = { kind: 'employees' };
type Resources = Awaited<ReturnType<typeof getKioskProductionScheduleResources>>;
type Schedule = Awaited<ReturnType<typeof getKioskProductionSchedule>>;
type Search = Pick<NonNullable<Parameters<typeof getKioskProductionSchedule>[0]>, 'q' | 'productNos' | 'resourceCds' | 'page' | 'pageSize'>;
export type Target = Sessions | Session | Employees | { kind: 'resources' } | ({ kind: 'schedule' } & Search);
type Roster = Awaited<ReturnType<typeof getKioskEmployees>>;
type Part = { version: string; value: unknown };
type Snapshot = { parts: Part[]; focus: Record<number, Part> };
type Stored = { format: 1; snapshot: Snapshot; checksum: string; lastUsedAt?: number };
const timeout = 2000;

export function tabletPartition(scope: TabletScope) {
  return `self-inspection:${scope.devicePartition}:${scope.plant}`;
}

function storageKey(scope: TabletScope, target: Target) {
  const suffix = target.kind === 'session' ? `session:${target.id}:${target.inspector}`
    : target.kind === 'list' ? `list:${target.status}:${target.resourceCd ?? ''}`
    : target.kind === 'schedule' ? `schedule:${JSON.stringify([target.q, target.productNos, target.resourceCds, target.page, target.pageSize])}`
    : target.kind;
  return `${tabletPartition(scope)}:${suffix}`;
}

async function digest(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

// 端末へ書き終わるまでの最新の内容。読む側はこちらを先に使い、古い保存は書かずに捨てる。
const waiting = new Map<string, Snapshot>();

export function __resetTabletInspectionWaitingForTests() {
  waiting.clear();
}

function drop(key: string) {
  waiting.delete(key);
  return store.removeFeatureData(key, () => true);
}

async function load(key: string, touch?: () => boolean): Promise<Snapshot | undefined> {
  const held = waiting.get(key);
  if (held) return { parts: held.parts.slice(), focus: { ...held.focus } };
  const entry = await raceWithTimeout(store.readFeatureData<Stored>(key), timeout, undefined).catch(() => undefined);
  if (!entry) return;
  if (entry.format === 1 && typeof entry.checksum === 'string' && Array.isArray(entry.snapshot?.parts) &&
      entry.checksum === await digest([key, entry.snapshot]).catch(() => null)) {
    // 変更なし（204）やオフラインでも、開いた記録の利用時刻を更新する。
    if (touch?.()) void store.writeFeatureData(key, { ...entry, lastUsedAt: Date.now() }).catch(() => {});
    return entry.snapshot;
  }
  void store.removeFeatureData(key, () => true).catch(() => {});
}

const afterPaint = () => new Promise<void>(resolve => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 1000 });
  else setTimeout(resolve);
});

async function persist(key: string, snapshot: Snapshot, current: () => boolean, ready?: Promise<void>) {
  waiting.set(key, snapshot);
  const latest = () => waiting.get(key) === snapshot;
  const release = () => { if (latest()) waiting.delete(key); };
  const write = async () => {
    await ready;
    if (!latest() || !current()) return false;
    const checksum = await digest([key, snapshot]);
    if (!latest() || !current()) return false;
    const record: Stored = { format: 1, snapshot, checksum, lastUsedAt: Date.now() };
    await store.writeFeatureData(key, record);
    return true;
  };
  // 打ち切った後も、書き終わるまでは保存待ちの内容を読む側に渡す。
  return raceWithTimeout(write().finally(release), timeout, false);
}

function readDetail(parts: Part[]): Detail {
  const { summary, itemCount } = parts[0].value as { summary: Detail; itemCount: number };
  const header = parts[1].value as Detail['template'];
  const focus = parts[2].value as Pick<Detail, 'focusedEntry' | 'focusedOperatorValues'>;
  const items = parts.slice(3, 3 + itemCount).map(p => p.value as Detail['template']['items'][number]);
  const entries = parts.slice(3 + itemCount).map(p => p.value as Detail['entries'][number]);
  if (!summary?.id || !header?.id || !Array.isArray(focus?.focusedEntry?.values ?? []) ||
      items.length !== itemCount || items.some(item => !item?.id) || entries.some(e => !Array.isArray(e?.values))) {
    throw new Error('Invalid inspection session');
  }
  return { ...summary, template: { ...header, items }, ...focus, entries };
}

function decode(target: Target, parts: Part[]) {
  if (target.kind === 'session') {
    const detail = readDetail(parts);
    if (detail.id !== target.id || (detail.focusedEntry && detail.focusedEntry.entryIndex !== target.entryIndex)) {
      throw new Error('Inspection entry mismatch');
    }
    return detail;
  }
  if (target.kind === 'employees') {
    const employees = parts.map(part => part.value) as Roster;
    if (employees.some(e => !e?.id || typeof e.displayName !== 'string')) throw new Error('Invalid employees');
    return employees;
  }
  if (target.kind === 'resources') {
    const count = parts[0].value as number;
    const resourceItems = parts.slice(1, 1 + count).map(p => p.value) as Resources['resourceItems'];
    const names = parts.slice(1 + count).map(p => p.value) as [string, string[]][];
    if (!Number.isInteger(count) || resourceItems.length !== count || resourceItems.some(item => !item?.resourceCd) ||
        names.some(pair => !Array.isArray(pair?.[1]))) throw new Error('Invalid resources');
    return { resources: resourceItems.map(item => item.resourceCd), resourceItems, resourceNameMap: Object.fromEntries(names) };
  }
  if (target.kind === 'schedule') {
    const page = parts[0].value as Omit<Schedule, 'rows'>;
    const rows = parts.slice(1).map(p => p.value) as Schedule['rows'];
    if (!Number.isInteger(page?.page) || rows.some(row => !row?.id)) throw new Error('Invalid schedule');
    return { ...page, rows };
  }
  const page = parts[0].value as Omit<List, 'sessions'>;
  const sessions = parts.slice(1).map(part => part.value) as List['sessions'];
  if (!Number.isInteger(page?.listLimit) || sessions.some(row => !row?.id)) throw new Error('Invalid inspection list');
  return { ...page, sessions };
}

// 検査項目と全個体のメタは1組だけ持ち、開いた個体の測定値だけを別に保つ。
function forEntry(snapshot: Snapshot, target: Target) {
  if (target.kind !== 'session') return snapshot.parts;
  const parts = snapshot.parts.slice();
  parts[2] = snapshot.focus[target.entryIndex] ?? { version: '0'.repeat(24), value: { focusedEntry: null } };
  return parts;
}

function merge(target: Target, parts: Part[], previous?: Snapshot): Snapshot {
  if (target.kind !== 'session') return { parts, focus: {} };
  const focus: Record<number, Part> = { [target.entryIndex]: parts[2] };
  if (previous) {
    const old = new Set(previous.parts);
    const { itemCount } = parts[0].value as { itemCount: number };
    for (const part of parts.slice(3 + itemCount)) {
      const index = (part.value as SelfInspectionLotEntryDto).entryIndex;
      if (index !== target.entryIndex && old.has(part) && previous.focus[index]) focus[index] = previous.focus[index];
    }
  }
  return { parts, focus };
}

// 保存前に開始した読み込みが後から戻っても、保存済みの値を巻き戻さない。
let saving = Promise.resolve();

export function revoked(error: unknown) {
  const status = (error as { response?: { status?: number } })?.response?.status;
  return status === 401 || status === 403 || status === 404 || status === 409 || status === 410;
}

async function sync(scope: TabletScope, target: Target, signal?: AbortSignal, show?: (value: unknown) => void) {
  const key = storageKey(scope, target);
  const start = saving;
  await start;
  const sameDevice = () => getResolvedClientKey() === scope.clientKey;
  const current = () => !signal?.aborted && sameDevice() && saving === start;
  let previous = await load(key, target.kind === 'session' ? current : undefined);
  let parts: Part[] | undefined;
  if (previous && current()) {
    try {
      parts = forEntry(previous, target);
      const local = decode(target, parts);
      if (target.kind !== 'session' || previous.focus[target.entryIndex] ||
          !(local as Detail).entries.some(e => e.entryIndex === target.entryIndex)) show?.(local);
    } catch {
      previous = undefined;
      parts = undefined;
      void drop(key).catch(() => {});
    }
  }
  if (!current()) throw new Error('Inspection request superseded');
  const request = (base?: Part[]) => api.post<{ parts: (Part | number)[] }>(
    '/part-measurement/self-inspection/local-data',
    { plant: scope.plant, target, versions: base?.map(p => p.version) },
    { signal }
  );
  try {
    const response = await request(parts);
    if (!current()) throw new Error('Inspection request superseded');
    if (response.status === 204 && parts) return decode(target, parts);
    const unpack = (delta: (Part | number)[], base?: Part[]) => {
      const next = delta.map(p => typeof p === 'number' ? base?.[p] : p);
      if (!next.every((p): p is Part => !!p && /^[a-f0-9]{24}$/.test(p.version))) throw new Error('Invalid inspection delta');
      return { next, result: decode(target, next) };
    };
    let update;
    try {
      update = unpack(response.data.parts, parts);
    } catch (error) {
      if (!parts) throw error;
      previous = undefined;
      update = unpack((await request()).data.parts);
    }
    if (!current()) throw new Error('Inspection request superseded');
    const snapshot = merge(target, update.next, previous);
    // 端末への保存は表示を待たせない。この後の測定値の保存は、保存待ちの内容の上に重ねる。
    void persist(key, snapshot, sameDevice, afterPaint()).then(async persisted => {
      if (persisted && current() && target.kind === 'list') await pruneSessions(scope, current);
    }).catch(() => {});
    return update.result;
  } catch (error) {
    if (current() && revoked(error)) void drop(key).catch(() => {});
    throw error;
  }
}

export function isVerifyingTabletSession(query: { data: unknown; dataUpdatedAt: number }) {
  return !!query.data && query.dataUpdatedAt === 0;
}

export function tabletQuery<T>(client: QueryClient, key: QueryKey, scope: TabletScope, target: Target) {
  const queryKey = [...key, tabletPartition(scope)];
  return {
    queryKey,
    networkMode: 'always' as const,
    gcTime: 0,
    refetchInterval: ({ state }: { state: { data: unknown; dataUpdatedAt: number; error: Error | null } }) =>
      target.kind === 'session' && state.error && isVerifyingTabletSession(state) && !revoked(state.error) ? 10_000 : false as const,
    retry: (count: number, error: Error) => !revoked(error) && count < 1,
    refetchOnMount: 'always' as const,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const start = saving;
      try {
        return await sync(scope, target, signal, value => {
          if (!client.getQueryData(queryKey)) {
            // 端末から復元したセッションはサーバー確認成功まで取得時刻を 0 にする。
            client.setQueryData(queryKey, value, target.kind === 'session' ? { updatedAt: 0 } : undefined);
          }
        }) as T;
      } catch (error) {
        if (signal.aborted || saving === start || revoked(error)) throw error;
        return await sync(scope, target, signal) as T;
      }
    }
  };
}

// 保存応答は差分APIの版を持たない。変更した部分だけ次回必ず照合する。
const unversioned = (value: unknown): Part => ({ value, version: '0'.repeat(24) });
function afterWrite(task: () => Promise<void>) {
  saving = saving.then(task).catch(() => {});
}

async function pruneSessions(scope: TabletScope, current: () => boolean) {
  const prefix = tabletPartition(scope);
  const sessionPrefix = `${prefix}:session:`;
  const sessions = await store.listFeatureDataKeys(sessionPrefix);
  if (!sessions.length) return;
  const lists = await store.listFeatureDataKeys(`${prefix}:list:`);
  if (!lists.length) return;
  const retained = new Set<string>();
  for (const key of lists) {
    const snapshot = await load(key);
    if (!snapshot || !current()) return;
    for (const row of snapshot.parts.slice(1)) retained.add((row.value as List['sessions'][number]).id);
  }
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  for (const key of sessions) {
    if (!current()) return;
    const id = key.slice(sessionPrefix.length, key.lastIndexOf(':'));
    if (retained.has(id)) continue;
    // 読み直された直後の記録は削除しない。時刻のない旧形式はここから7日間残す。
    const entry = await store.readFeatureData<Stored>(key);
    if (!entry || !current()) continue;
    if (entry.lastUsedAt == null) {
      await store.writeFeatureData(key, { ...entry, lastUsedAt: Date.now() });
    } else if (entry.lastUsedAt < cutoff) {
      await store.removeFeatureData(key, value => current() && (value as Stored).lastUsedAt === entry.lastUsedAt);
    }
  }
}

async function updateLists(scope: TabletScope, id: string, detail?: Detail) {
  const prefix = `${tabletPartition(scope)}:list:`;
  const stored = await raceWithTimeout(store.listFeatureDataKeys(prefix), timeout, []);
  for (const key of new Set([...stored, ...[...waiting.keys()].filter(k => k.startsWith(prefix))])) {
    const snapshot = await load(key);
    if (!snapshot) continue;
    const index = snapshot.parts.findIndex(p => (p.value as Detail).id === id);
    if (index < 1) continue;
    const row = snapshot.parts[index].value as List['sessions'][number];
    if (detail && row.status === detail.status) {
      snapshot.parts[index] = unversioned({ ...row, completedEntryCount: detail.completedEntryCount,
        pendingReviewCount: detail.pendingReviewCount });
    } else snapshot.parts.splice(index, 1);
    await persist(key, snapshot, () => true);
  }
}

export function saveTabletEntry(scope: TabletScope, id: string, saved: SelfInspectionLotEntryDto, inspector: boolean) {
  afterWrite(async () => {
    const target: Session = { kind: 'session', id, inspector, entryIndex: saved.entryIndex };
    const key = storageKey(scope, target);
    const previous = await load(key);
    if (!previous) return;
    const parts = forEntry(previous, target);
    const detail = applySelfInspectionEntrySaveToSessionCache(readDetail(parts), saved, saved.entryIndex,
      inspector ? 'inspector' : 'operator')!;
    const { template, entries, focusedEntry, focusedOperatorValues, ...summary } = detail;
    const count = template.items.length;
    const old = new Map(parts.slice(3 + count).map(p => [(p.value as SelfInspectionLotEntryDto).entryIndex, p]));
    const next = [
      unversioned({ summary, itemCount: count }), parts[1], unversioned({ focusedEntry, focusedOperatorValues }),
      ...parts.slice(3, 3 + count),
      ...entries.map(e => e.entryIndex === saved.entryIndex ? unversioned(e) : old.get(e.entryIndex)!)
    ];
    await persist(key, merge(target, next, previous), () => true);
    if (saved.persistenceStatus !== 'draft') await updateLists(scope, id, detail);
  });
}

export function clearTabletSession(scope: TabletScope, client: QueryClient, id: string) {
  afterWrite(async () => {
    await Promise.all([false, true].map(inspector =>
      raceWithTimeout(drop(storageKey(scope, { kind: 'session', id, inspector, entryIndex: 0 })), timeout, undefined)));
    await updateLists(scope, id);
  });
  client.removeQueries({ type: 'inactive', predicate: ({ queryKey }) =>
    queryKey[1] === id && queryKey[3] === tabletPartition(scope) });
}
