import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react';

import { api } from '../../../api/client';
import { weakEntityTag } from '../offline/httpEtag';

import { isCacheableKioskImagePath, kioskImageScope, normalizeImagePath, parseImageEtag } from './kioskImageCachePolicy';
import { imageIdentity, readImage, updateImage } from './kioskImageIndexedDb';

import type { AxiosResponse } from 'axios';

type Version = { url: string; readers: number; retired: boolean };
type Entry = {
  listeners: Set<() => void>;
  owner: symbol;
  evict: () => void;
  revalidate: (key: string) => void;
  version?: Version;
  failed: boolean;
  pending: boolean;
  needsValidation: boolean;
};

function revokeIfUnused(version: Version) {
  if (version.retired && !version.readers) URL.revokeObjectURL?.(version.url);
}

function retire(version?: Version) {
  if (!version) return;
  version.retired = true;
  revokeIfUnused(version);
}

async function canDecodeImageBlob(blob: Blob): Promise<boolean> {
  if (blob.type === 'image/svg+xml' || typeof globalThis.createImageBitmap !== 'function') return true;
  try {
    const bitmap = await globalThis.createImageBitmap(blob);
    bitmap.close?.();
    return true;
  } catch {
    return false;
  }
}

function responseTag(headers: AxiosResponse['headers'] | undefined): unknown {
  try {
    if (!headers) return undefined;
    const direct = headers.etag ?? headers.ETag;
    if (direct !== undefined) return direct;
    return typeof headers.get === 'function' ? headers.get('etag') : undefined;
  } catch {
    return undefined;
  }
}

async function fetchImage(path: string, etag: string | null, current: () => boolean) {
  const full = () => api.get<Blob>(path, { responseType: 'blob' });
  if (!etag) return full();
  const response = await api.get<Blob>(path, {
    responseType: 'blob',
    headers: { 'If-None-Match': etag },
    validateStatus: status => (status >= 200 && status < 300) || status === 304
  });
  if (response.status === 304) {
    const tag = responseTag(response.headers);
    const hasTag = tag !== undefined && tag !== null && (typeof tag !== 'string' || tag.trim() !== '');
    const parsedTag = hasTag ? parseImageEtag(tag) : null;
    if (hasTag && (!parsedTag || weakEntityTag(parsedTag) !== weakEntityTag(etag)) && current()) {
      return full();
    }
  }
  return response;
}

// Both hooks can request the same path. Charge it to the LRU that first loaded it.
const entries = new Map<string, Entry>();
let scope: string | null = null;
let onlineListenerBound = false;

function handleOnline() {
  const key = kioskImageScope();
  if (!key || scope !== key) return;
  for (const entry of entries.values()) {
    if (entry.listeners.size > 0 && entry.needsValidation && !entry.pending) {
      entry.revalidate(key);
    }
  }
}

function ensureOnlineListener() {
  if (onlineListenerBound || typeof window === 'undefined') return;
  onlineListenerBound = true;
  window.addEventListener('online', handleOnline);
}

export function invalidateKioskImageCache(rawPath: string): void {
  if (!isCacheableKioskImagePath(rawPath)) return;
  const key = kioskImageScope();
  if (!key) return;
  const path = normalizeImagePath(rawPath);
  const entry = entries.get(path);
  if (entry) {
    entries.delete(path);
    retire(entry.version);
  }
  void imageIdentity(key, path).then(identity => {
    if (identity && kioskImageScope() === key) {
      return updateImage(identity, 'delete', () => kioskImageScope() === key);
    }
  });
}

export function createKioskImageLoader(limit: number) {
  const owner = Symbol();
  const size = () => [...entries.values()].filter(entry => entry.owner === owner && entry.version).length;

  function reset() {
    for (const entry of entries.values()) retire(entry.version);
    entries.clear();
    scope = null;
  }

  function evict() {
    let count = size();
    for (const [path, entry] of entries) {
      if (count <= limit) break;
      if (entry.owner !== owner || !entry.version) continue;
      if (entry.listeners.size || entry.pending) continue;
      entries.delete(path);
      count--;
      retire(entry.version);
    }
  }

  async function load(path: string, key: string, entry: Entry) {
    const current = () => entries.get(path) === entry && kioskImageScope() === key;
    const publish = (blob?: Blob) => {
      const previous = entry.version;
      entry.version = blob ? { url: URL.createObjectURL(blob), readers: 0, retired: false } : undefined;
      entry.failed = !blob;
      retire(previous);
      entry.listeners.forEach(notify => notify());
    };
    const identity = await imageIdentity(key, path);
    let cached = identity ? await readImage(identity, current) : undefined;
    try {
      if (!current()) return;
      if (cached && !entry.version) {
        if (await canDecodeImageBlob(cached.blob)) {
          if (!current()) return;
          publish(cached.blob);
        } else {
          if (!current()) return;
          cached = undefined;
          if (identity) await updateImage(identity, 'delete', current);
        }
      }
      const response = await fetchImage(path, cached?.etag ?? null, current);
      if (!current()) return;
      if (response.status === 304 && cached?.etag) {
        entry.needsValidation = false;
        await updateImage(cached, 'touch', current);
        return;
      }
      if (response.status != null && response.status !== 200) throw Object.assign(new Error('Image request failed'), { response });
      const blob = response.data;
      if (!(blob instanceof Blob) || !blob.size || !(await canDecodeImageBlob(blob))) throw new Error('Invalid image');
      if (!current()) return;
      entry.needsValidation = false;
      publish(blob);
      if (identity) await updateImage(identity, { blob, etag: parseImageEtag(responseTag(response.headers)) }, current);
    } catch (error) {
      if (!current()) return;
      const status = (error as { response?: { status?: number } } | null)?.response?.status;
      const denied = status !== undefined && [401, 403, 404, 410].includes(status);
      if (denied || !entry.version) {
        entry.needsValidation = false;
        publish();
      } else {
        entry.needsValidation = true;
      }
      if (denied && identity) await updateImage(identity, 'delete', current);
    } finally {
      entry.pending = false;
      if (entries.get(path) === entry && (!current() || entry.failed)) {
        entries.delete(path);
        retire(entry.version);
      }
      evict();
    }
  }

  function useImage(rawPath: string | null, errorMessage: string) {
    const eligible = !!rawPath && isCacheableKioskImagePath(rawPath);
    const key = eligible ? kioskImageScope() : null;
    const path = rawPath && key ? normalizeImagePath(rawPath) : null;
    const subscription = useMemo(() => {
      // Keep errors with the affected subscriber, so new mounts can retry immediately.
      let failed = false;
      function snapshot() {
        if (failed) return 'error' as const;
        return path && scope === key ? entries.get(path)?.version : undefined;
      }
      function subscribe(notify: () => void) {
        if (!eligible || key !== kioskImageScope()) return () => {};
        ensureOnlineListener();
        if (scope !== key) {
          reset();
          scope = key;
        }
        if (!path || !key) return () => {};
        const existing = entries.get(path);
        const entry: Entry = existing ?? {
          owner,
          evict,
          revalidate: (activeKey: string) => {
            entry.pending = true;
            void load(path, activeKey, entry);
          },
          listeners: new Set(),
          failed: false,
          pending: true,
          needsValidation: false
        };
        entries.delete(path);
        entries.set(path, entry);
        const changed = () => {
          failed = entry.failed;
          notify();
        };
        entry.listeners.add(changed);
        if (!existing) void load(path, key, entry);
        else if (entry.failed) changed();
        else if (entry.needsValidation && !entry.pending) entry.revalidate(key);
        return () => {
          entry.listeners.delete(changed);
          entry.evict();
        };
      }
      return { subscribe, snapshot };
    }, [eligible, key, path]);
    const version = useSyncExternalStore(subscription.subscribe, subscription.snapshot, () => undefined);
    // A committed image owns its URL until React commits the replacement or unmounts it.
    useLayoutEffect(() => {
      if (!version || version === 'error') return;
      version.readers++;
      return () => {
        version.readers--;
        revokeIfUnused(version);
      };
    }, [version]);
    return {
      enabled: !!path,
      blobUrl: version && version !== 'error' ? version.url : null,
      error: version === 'error' ? errorMessage : null
    };
  }

  return { useImage, reset, size };
}
