import { useSyncExternalStore } from 'react';

import { stocktakeErrorMessage } from '../../../api/domains/stocktake';

import type { StocktakeTargetDto } from '@raspi-system/slip-match-core';

// The count buttons change the number at once and save behind it, one request per record at a time.
// The state lives outside React so leaving the record neither drops a save nor hides its failure.
type Put = (count: number | null) => Promise<StocktakeTargetDto>;
type OnSaved = (saved: StocktakeTargetDto) => Promise<void>;
type Entry = { count: number | null; inFlight: boolean; put: Put; onSaved: OnSaved };
type State = { entries: ReadonlyMap<string, Entry>; error?: string };

const listeners = new Set<() => void>();
const waiters = new Map<string, Array<(saved: boolean) => void>>();
let epoch = 0;
let state: State = { entries: new Map() };

function set(next: State) {
  state = next;
  listeners.forEach(listener => listener());
}

function change(id: string, entry: Entry | undefined, error = state.error) {
  const entries = new Map(state.entries);
  if (entry) entries.set(id, entry);
  else entries.delete(id);
  set({ entries, error });
}

function settle(id: string, saved: boolean) {
  const done = waiters.get(id) ?? [];
  waiters.delete(id);
  done.forEach(resolve => resolve(saved));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useStocktakeCountSave(id?: string) {
  const current = useSyncExternalStore(subscribe, () => state);
  const entry = id ? current.entries.get(id) : undefined;
  return { count: entry?.count, saving: !!entry, error: current.error };
}

export function clearStocktakeCountError() {
  if (state.error) set({ ...state, error: undefined });
}

async function drain(id: string) {
  const mine = epoch;
  try {
    for (;;) {
      const entry = state.entries.get(id)!;
      const sent = entry.count;
      const saved = await entry.put(sent);
      if (epoch !== mine) return;
      // Keep each saved value in the cache, so a later failure falls back to what the server holds.
      await state.entries.get(id)!.onSaved(saved);
      if (epoch !== mine) return;
      if (state.entries.get(id)!.count !== sent) continue;
      // The query cache tells its views on the next tick; drop the pressed value only after that, or the old number flashes back.
      await new Promise(resolve => setTimeout(resolve, 0));
      if (epoch !== mine) return;
      if (state.entries.get(id)!.count !== sent) continue;
      change(id, undefined);
      settle(id, true);
      return;
    }
  } catch (failure) {
    if (epoch !== mine) return;
    change(id, undefined, stocktakeErrorMessage(failure, '個数を保存できません'));
    settle(id, false);
  }
}

export function saveStocktakeCount(id: string, count: number | null, put: Put, onSaved: OnSaved) {
  if (navigator.onLine === false) {
    set({ ...state, error: 'オフラインです' });
    return Promise.resolve(false);
  }
  const started = state.entries.get(id)?.inFlight;
  change(id, { count, inFlight: true, put, onSaved });
  const result = new Promise<boolean>(resolve => { waiters.set(id, [...waiters.get(id) ?? [], resolve]); });
  if (!started) void drain(id);
  return result;
}

export function resetStocktakeCountSaves() {
  epoch++;
  waiters.clear();
  set({ entries: new Map() });
}
