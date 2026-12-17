import { useEffect, useState } from 'react';

import { resolveInventoryTag, type InventoryItem, type InventoryTag, type ResolvedInventoryTag } from '../api/client';
import { inventoryKeys } from '../api/queryKeys/itemInventory';
import { isKioskInputLocked } from '../features/kiosk/connectivity/kioskInputLock';
import { inventoryPlantKey } from '../features/kiosk/inventory/inventoryPlant';
import { resolveNfcRuntimeContract } from '../features/nfc/nfcRuntimeContract';

import type { NfcStreamPolicy } from '../features/nfc/nfcPolicy';
import type { ProductionSchedulePlant } from '@raspi-system/shared-types';
import type { QueryClient } from '@tanstack/react-query';

export interface NfcEvent {
  uid: string;
  timestamp: string;
  receivedAt?: number;
  readerSerial?: string;
  type?: string;
  eventId?: number;
  eventKey?: string;
  inventoryPlant?: ProductionSchedulePlant;
  inventoryTag?: ResolvedInventoryTag;
  inventoryPlantError?: string;
  inventoryTagNeedsRefresh?: boolean;
  inventoryTagFromCache?: boolean;
}

type NfcSubscriberRole = 'legacy' | 'inventory' | 'inventory-error';
type NfcSubscriber = { role: NfcSubscriberRole; suppressInventoryRouting: boolean; inventoryPlant?: ProductionSchedulePlant; inventoryQueryClient?: QueryClient; setEvent: (event: NfcEvent | null) => void };

const isBrowser = typeof window !== 'undefined';
const LAST_EVENT_ID_KEY = 'kiosk-last-event-id';

const readStoredEventId = () => {
  if (!isBrowser) return null;
  const raw = window.sessionStorage.getItem(LAST_EVENT_ID_KEY);
  if (!raw) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : null;
};

const persistEventId = (eventId: number) => {
  if (!isBrowser) return;
  window.sessionStorage.setItem(LAST_EVENT_ID_KEY, String(eventId));
};

type NfcHub = {
  subscribers: Set<NfcSubscriber>;
  socket: WebSocket | null;
  reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  candidateIndex: number;
  activeSince: string | null;
  lastEventKey: string | null;
  lastProcessedEventId: number | null;
  generation: number;
  classificationQueue: Promise<void>;
};

const hub: NfcHub = {
  subscribers: new Set(),
  socket: null,
  reconnectTimer: undefined,
  candidateIndex: 0,
  activeSince: null,
  lastEventKey: null,
  lastProcessedEventId: null,
  generation: 0,
  classificationQueue: Promise.resolve(),
};

function closeHubSocket() {
  hub.generation += 1;
  if (hub.reconnectTimer !== undefined) clearTimeout(hub.reconnectTimer);
  hub.reconnectTimer = undefined;
  hub.socket?.close();
  hub.socket = null;
  hub.activeSince = null;
  hub.lastEventKey = null;
  hub.classificationQueue = Promise.resolve();
}

function notifySubscribers(event: NfcEvent, role: NfcSubscriberRole) {
  // A tag read just before the lock can finish classifying after it.
  if (isKioskInputLocked()) return;
  for (const subscriber of hub.subscribers) {
    if (subscriber.role === role) subscriber.setEvent(event);
  }
}

const tagIndexes = new WeakMap<InventoryTag[], Map<string, InventoryTag>>();

function cachedInventoryEvent(event: NfcEvent, plant: ProductionSchedulePlant): NfcEvent | null {
  const client = [...hub.subscribers].find((subscriber) => subscriber.role === 'inventory' && subscriber.inventoryQueryClient)?.inventoryQueryClient;
  if (!client || client.getQueryState(inventoryPlantKey(inventoryKeys.tagsAll, plant))?.status !== 'success') return null;
  const tags = client.getQueryData<InventoryTag[]>(inventoryPlantKey(inventoryKeys.tagsAll, plant));
  if (!tags) return null;
  let index = tagIndexes.get(tags);
  if (!index) {
    index = new Map(tags.map((tag) => [tag.uid, tag]));
    tagIndexes.set(tags, index);
  }
  const tag = index.get(event.uid);
  if (!tag) return null;
  if (tag.kind !== 'ITEM') return { ...event, inventoryTag: tag };
  if (!tag.compartment) return { ...event, inventoryTag: tag, inventoryTagFromCache: true };
  const items = client.getQueryData<InventoryItem[]>(inventoryPlantKey(inventoryKeys.itemsAll, plant));
  const item = items?.find((entry) => entry.compartments.some((compartment) => compartment.id === tag.compartment?.id));
  const compartment = item?.compartments.find((entry) => entry.id === tag.compartment?.id);
  const complete = compartment && item && Array.isArray(item.photos) && Number.isFinite(compartment.stockQuantity);
  return {
    ...event,
    inventoryTag: { ...tag, compartment: complete ? { ...compartment, item } : { ...tag.compartment, stockQuantity: NaN, item: { ...tag.compartment.item, photos: [] } } },
    inventoryTagNeedsRefresh: !complete,
    inventoryTagFromCache: true,
  };
}

function enqueueEvent(event: NfcEvent, generation: number) {
  // Keep a scan private even if its armed reader unmounts before the queue reaches it.
  const suppressInventoryRouting = [...hub.subscribers].some((subscriber) => subscriber.suppressInventoryRouting);
  hub.classificationQueue = hub.classificationQueue
    .then(async () => {
      if (generation !== hub.generation || hub.subscribers.size === 0) return;
      const subscribers = [...hub.subscribers].filter(subscriber => subscriber.role === 'inventory');
      const inventory = subscribers.find(subscriber => subscriber.inventoryPlant) ?? subscribers[0];
      if (suppressInventoryRouting || !inventory) {
        notifySubscribers(event, 'legacy');
        return;
      }
      const plant = inventory.inventoryPlant ?? 'mishima';
      const scan = inventory.inventoryPlant ? { ...event, inventoryPlant: plant } : event;
      try {
        const cached = cachedInventoryEvent(scan, plant);
        if (cached) {
          notifySubscribers(cached, 'inventory');
          return;
        }
        const inventoryTag = plant === 'sendai' ? await resolveInventoryTag(event.uid, plant) : await resolveInventoryTag(event.uid);
        if (generation !== hub.generation || hub.subscribers.size === 0) return;
        notifySubscribers(inventoryTag ? { ...scan, inventoryTag } : event, inventoryTag ? 'inventory' : 'legacy');
      } catch (error) {
        if (generation !== hub.generation) return;
        const data = (error as { response?: { data?: { errorCode?: string; message?: string } } })?.response?.data;
        // Only the inventory screen subscribes to errors. It may have closed during resolution.
        if (data?.errorCode === 'INVENTORY_PLANT_MISMATCH' && data.message &&
            [...hub.subscribers].some(subscriber => subscriber.role === 'inventory-error')) {
          notifySubscribers({ ...scan, inventoryPlantError: data.message }, 'inventory-error');
          return;
        }
        // Inventory lookup failure must not block the existing NFC flows.
        notifySubscribers(event, 'legacy');
      }
    })
    // Let subscriber effects consume each scan before delivering the next one.
    .finally(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
    .catch(() => {
      // A malformed or failed classification is isolated to this event.
    });
}

function startHubSocket(policy?: NfcStreamPolicy) {
  if (hub.socket || hub.subscribers.size === 0) return;
  const runtime = resolveNfcRuntimeContract(policy);
  if (runtime.policy === 'disabled' || runtime.streamUrls.length === 0) return;
  hub.activeSince = new Date().toISOString();
  hub.candidateIndex = 0;
  const generation = hub.generation;
  if (hub.lastProcessedEventId === null) hub.lastProcessedEventId = readStoredEventId();

  const connect = () => {
    if (generation !== hub.generation || hub.subscribers.size === 0 || runtime.streamUrls.length === 0) return;
    try {
      const url = runtime.streamUrls[Math.min(hub.candidateIndex, runtime.streamUrls.length - 1)];
      let opened = false;
      const socket = new WebSocket(url);
      hub.socket = socket;
      socket.onopen = () => { opened = true; };
      socket.onmessage = (message) => {
        const receivedAt = performance.now();
        if (generation !== hub.generation) return;
        if (isKioskInputLocked()) return;
        try {
          const payload = JSON.parse(message.data) as Partial<NfcEvent>;
          if (typeof payload.uid !== 'string' || typeof payload.timestamp !== 'string') return;
          if (hub.activeSince && payload.timestamp < hub.activeSince) return;
          const eventId = typeof payload.eventId === 'number' ? payload.eventId : null;
          if (eventId !== null) {
            const lastProcessed = hub.lastProcessedEventId ?? readStoredEventId();
            if (lastProcessed !== null && eventId <= lastProcessed) return;
            hub.lastProcessedEventId = eventId;
            persistEventId(eventId);
          }
          const eventKey = `${payload.uid}:${payload.timestamp}`;
          if (eventId === null && hub.lastEventKey === eventKey) return;
          hub.lastEventKey = eventKey;
          enqueueEvent({ ...payload, receivedAt } as NfcEvent, generation);
        } catch {
          // Ignore malformed payloads.
        }
      };
      socket.onclose = () => {
        if (generation !== hub.generation || hub.socket !== socket || hub.subscribers.size === 0) return;
        hub.socket = null;
        if (!opened && hub.candidateIndex < runtime.streamUrls.length - 1) {
          hub.candidateIndex += 1;
          hub.reconnectTimer = setTimeout(connect, 100);
          return;
        }
        hub.reconnectTimer = setTimeout(connect, 2000);
      };
      socket.onerror = () => {
        // onclose handles reconnects; connection failures are expected when the agent is off.
      };
    } catch {
      if (generation !== hub.generation || hub.subscribers.size === 0) return;
      const hasFallback = hub.candidateIndex < runtime.streamUrls.length - 1;
      if (hasFallback) hub.candidateIndex += 1;
      hub.reconnectTimer = setTimeout(connect, hasFallback ? 100 : 2000);
    }
  };
  connect();
}

export function useNfcStream(
  enabled = false,
  policy?: NfcStreamPolicy,
  options: { role?: NfcSubscriberRole; suppressInventoryRouting?: boolean; inventoryPlant?: ProductionSchedulePlant; inventoryQueryClient?: QueryClient } = {},
) {
  const [event, setEvent] = useState<NfcEvent | null>(null);
  const inventoryPlant = options.inventoryPlant;
  const inventoryQueryClient = options.inventoryQueryClient;
  const role = options.role ?? 'legacy';
  const suppressInventoryRouting = options.suppressInventoryRouting ?? false;

  useEffect(() => {
    if (!enabled) {
      setEvent(null);
      return;
    }
    const subscriber: NfcSubscriber = { role, suppressInventoryRouting, inventoryPlant, inventoryQueryClient, setEvent };
    hub.subscribers.add(subscriber);
    // Error delivery depends on the router's lookup and never needs its own connection.
    if (role !== 'inventory-error') startHubSocket(policy);
    return () => {
      hub.subscribers.delete(subscriber);
      setEvent(null);
      if (hub.subscribers.size === 0) closeHubSocket();
    };
  }, [enabled, policy, role, suppressInventoryRouting, inventoryPlant, inventoryQueryClient]);

  return event;
}
