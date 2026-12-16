import { useEffect, useRef } from 'react';

import { resolveInventoryTag } from '../../../api/client';
import { inventoryKeys } from '../../../api/queryKeys/itemInventory';

import { isClientError, messageFromError, playInventoryTone } from './inventoryPageModel';
import { inventoryPlantKey, useInventoryPlant } from './inventoryPlant';
import { INVENTORY_QUEUE_FULL_MESSAGE } from './offline/inventoryOfflineQueueStore';
import { isRetryableInventoryError } from './offline/inventoryOutboxRunner';
import { useInventoryOfflineQueue } from './offline/useInventoryOfflineQueue';

import type { InventoryQueueInput } from './offline/inventoryOfflineQueueStore';
import type { InventoryItem, InventoryMovementTransaction, InventoryTag, ResolvedInventoryTag } from '../../../api/client';
import type { useInventoryMutations } from '../../../api/hooks';
import type { NfcEvent } from '../../../hooks/useNfcStream';
import type { QueryClient } from '@tanstack/react-query';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

type Options = {
  canIssue: () => boolean;
  machineRef: MutableRefObject<string | null>;
  editingRef: MutableRefObject<boolean>;
  selectMachine: (id: string | null) => void;
  drainEventsRef: MutableRefObject<() => Promise<void>>;
  drainingRef: MutableRefObject<boolean>;
  flowRef: MutableRefObject<{
    restockMode: boolean;
    restockTagUid: string | null;
    selectedTag: InventoryTag | null;
    processing: boolean;
  }>;
  eventQueueRef: MutableRefObject<NfcEvent[]>;
  queryClient: QueryClient;
  setMessage: Dispatch<SetStateAction<string>>;
  setMessageKind: Dispatch<SetStateAction<'info' | 'success' | 'error'>>;
  mountedRef: MutableRefObject<boolean>;
  setPanel: Dispatch<SetStateAction<'none' | 'quantity'>>;
  selectTag: (tag: InventoryTag | null) => void;
  setRestockMode: Dispatch<SetStateAction<boolean>>;
  setQuantityError: Dispatch<SetStateAction<string | null>>;
  setLastTransaction: Dispatch<SetStateAction<InventoryMovementTransaction | null>>;
  selectionVerificationRef: MutableRefObject<Promise<boolean> | null>;
  verificationGenerationRef: MutableRefObject<number>;
  setRefreshingTag: Dispatch<SetStateAction<boolean>>;
  runOperation: (operation: () => Promise<boolean>, onError: (error: unknown) => Promise<void> | void) => Promise<void>;
  mutations: ReturnType<typeof useInventoryMutations>;
  completeMovement: (transaction: InventoryMovementTransaction, restock: boolean) => Promise<void>;
  handleTouchError: (error: unknown) => Promise<void>;
};

export function useInventoryNfcQueue({
  canIssue, machineRef, selectMachine, editingRef,
  drainEventsRef, drainingRef, flowRef, eventQueueRef, queryClient,
  setMessage, setMessageKind, mountedRef, setPanel, selectTag,
  setRestockMode, setQuantityError, setLastTransaction, selectionVerificationRef,
  verificationGenerationRef, setRefreshingTag,
  runOperation, mutations, completeMovement, handleTouchError,
}: Options) {
  const plant = useInventoryPlant();
  const outbox = useInventoryOfflineQueue(setMessage, setMessageKind);
  const canIssueRef = useRef(canIssue);
  canIssueRef.current = canIssue;
  useEffect(() => {
    drainEventsRef.current = async () => {
      if (drainingRef.current || flowRef.current.processing) return;
      drainingRef.current = true;
      try {
        while (eventQueueRef.current.length > 0 && !flowRef.current.processing) {
          const event = eventQueueRef.current[0];
          if (!event) continue;
          let tag: ResolvedInventoryTag | null;
          try {
            const samePlant = !event.inventoryPlant || event.inventoryPlant === plant;
            if (samePlant && event.inventoryPlantError) throw new Error(event.inventoryPlantError);
            tag = (samePlant ? event.inventoryTag : null) ?? await resolveInventoryTag(event.uid, plant);
          } catch (error) {
            if (eventQueueRef.current[0] !== event) continue;
            eventQueueRef.current.shift();
            if (isClientError(error)) void queryClient.invalidateQueries({ queryKey: inventoryKeys.tagsAll });
            setMessage(messageFromError(error));
            setMessageKind('error');
            playInventoryTone('error');
            continue;
          }
          if (!mountedRef.current) return;
          if (eventQueueRef.current[0] !== event) continue;
          // A touch operation may have acquired the lock during an uncached lookup.
          if (flowRef.current.processing) {
            eventQueueRef.current[0] = { ...event, inventoryTag: tag ?? undefined };
            break;
          }
          eventQueueRef.current.shift();
          if (!tag) continue;
          const flow = flowRef.current;
          if (tag.kind === 'MACHINE') {
            if (!flow.restockMode && flow.selectedTag?.compartment && !editingRef.current) {
              selectMachine(tag.machine.id);
            }
            continue;
          }
          setPanel('none');
          if (tag.kind === 'RESTOCK') {
            selectTag(null);
            flow.restockMode = true;
            flow.restockTagUid = tag.uid;
            setRestockMode(true);
            setMessage('補充モードです。アイテムNFCタグを読み取ってください');
            setMessageKind('info');
            continue;
          }
          if (tag.kind === 'ITEM') {
            if (!tag.compartment) {
              selectTag(null);
              if (event.inventoryTagFromCache) void queryClient.invalidateQueries({ queryKey: inventoryKeys.tagsAll });
              setMessage('アイテムNFCタグに区画が割り当てられていません');
              setMessageKind('error');
              playInventoryTone('error');
              continue;
            }
            let itemTag = tag;
            if (event.inventoryTagNeedsRefresh && !Number.isFinite(tag.compartment.stockQuantity)) {
              const id = tag.compartment.id;
              const items = queryClient.getQueryData<InventoryItem[]>(inventoryPlantKey(inventoryKeys.itemsAll, plant));
              const item = items?.find(row => row.compartments.some(c => c.id === id));
              const cached = item?.compartments.find(c => c.id === id);
              if (item && cached) itemTag = { ...tag, compartment: { ...cached, item } };
            }
            selectTag(itemTag);
            setQuantityError(null);
            setLastTransaction((current) => current?.compartmentId === tag.compartment?.id ? current : null);
            setMessage(flow.restockMode ? '数量NFCタグを読み取って補充してください' : '数量NFCタグを読み取ってください');
            setMessageKind('info');
            if ((event.inventoryTagFromCache || event.inventoryTagNeedsRefresh) && !selectionVerificationRef.current) {
              const cachedTag = itemTag;
              const generation = verificationGenerationRef.current;
              setRefreshingTag(Boolean(event.inventoryTagNeedsRefresh));
              const verification = resolveInventoryTag(event.uid, plant).then((latest) => {
                if (!mountedRef.current || generation !== verificationGenerationRef.current) return false;
                const unchanged = latest?.kind === 'ITEM' && Boolean(latest.compartment) && latest.compartment?.id === cachedTag.compartment?.id;
                selectTag(latest?.kind === 'ITEM' && latest.compartment ? latest : null);
                setLastTransaction((current) => current?.compartmentId === latest?.compartment?.id ? current : null);
                if (!unchanged) {
                  void queryClient.invalidateQueries({ queryKey: inventoryKeys.tagsAll });
                  setPanel('none');
                  setQuantityError(null);
                  if (!latest || latest.kind !== 'ITEM' || !latest.compartment) {
                    setMessage('タグの登録が変わりました');
                    setMessageKind('error');
                    playInventoryTone('error');
                  }
                }
                return unchanged;
              }).catch((error) => {
                if (!mountedRef.current || generation !== verificationGenerationRef.current) return false;
                if (isClientError(error) || !Number.isFinite(cachedTag.compartment!.stockQuantity)) {
                  selectTag(null);
                  setMessage(isClientError(error) ? messageFromError(error) : '通信できませんでした');
                  setMessageKind('error');
                  playInventoryTone('error');
                  return false;
                }
                return true;
              }).finally(() => {
                if (selectionVerificationRef.current === verification) selectionVerificationRef.current = null;
                if (mountedRef.current && generation === verificationGenerationRef.current) setRefreshingTag(false);
              });
              selectionVerificationRef.current = verification;
            }
            continue;
          }
          if (tag.kind !== 'QUANTITY' || !canIssueRef.current()) continue;
          let touchRoute = false;
          await runOperation(async () => {
            const generation = verificationGenerationRef.current;
            const selected = flow.selectedTag;
            const compartment = selected?.compartment;
            if (!compartment || !Number.isFinite(compartment.stockQuantity)) {
              setMessage('先にアイテムNFCタグを読み取ってください');
              setMessageKind('error');
              playInventoryTone('error');
              return false;
            }
            const restock = flow.restockMode;
            touchRoute = !selected.uid || (restock && !flow.restockTagUid);
            const idempotencyKey = `nfc-${event.eventKey ?? event.eventId ?? `${event.uid}-${event.timestamp}`}`;
            const createdAt = new Date().toISOString();
            const queueMovement = async (request: InventoryQueueInput, flush = false) => {
              const records = await outbox.save({ ...request, display: {
                itemName: compartment.item?.name,
                quantity: request.route === 'touchTransaction' ? request.body.quantity : tag.quantity!, restock,
              } });
              if (flush) void outbox.flush().catch(error => console.warn('Inventory offline replay failed', error));
              if (!mountedRef.current || generation !== verificationGenerationRef.current) return false;
              const pending = records.filter(record => record.status === 'pending').length;
              const failed = records.length - pending;
              setLastTransaction(null);
              setQuantityError(null);
              selectMachine(null);
              flow.restockMode = false;
              flow.restockTagUid = null;
              setRestockMode(false);
              setMessage(`未送信 ${pending} 件${failed ? `・失敗 ${failed} 件` : ''}`);
              // The daily screen renders message text only for success/error; info shows the NFC prompt.
              setMessageKind(failed ? 'error' : 'success');
              playInventoryTone('success');
              return true;
            };
            let request: InventoryQueueInput;
            if (touchRoute) {
              let latestQuantity;
              try {
                latestQuantity = await resolveInventoryTag(tag.uid, plant);
              } catch (error) {
                if (!isRetryableInventoryError(error)) throw error;
                if (!Number.isInteger(tag.quantity) || !tag.quantity || tag.quantity <= 0 || tag.quantity > 999999) throw error;
                return queueMovement({
                  route: 'touchTransaction', createdAt,
                  body: { plant, compartmentId: compartment.id, quantity: tag.quantity, restock,
                    machineId: restock ? undefined : machineRef.current ?? undefined, idempotencyKey },
                }, await outbox.hasPending());
              }
              if (!mountedRef.current || generation !== verificationGenerationRef.current) return false;
              if (latestQuantity?.kind !== 'QUANTITY' || !latestQuantity.quantity || latestQuantity.quantity <= 0) {
                void queryClient.invalidateQueries({ queryKey: inventoryKeys.tagsAll });
                setMessage('タグの登録が変わりました');
                setMessageKind('error');
                return false;
              }
              request = {
                route: 'touchTransaction', createdAt,
                body: { plant, compartmentId: compartment.id, quantity: latestQuantity.quantity, restock,
                  machineId: restock ? undefined : machineRef.current ?? undefined, idempotencyKey },
              };
            } else {
              request = {
                route: 'transaction', createdAt,
                body: { plant, itemTagUid: selected.uid, expectedCompartmentId: compartment.id, quantityTagUid: tag.uid,
                  restockTagUid: flow.restockTagUid ?? undefined, restock, idempotencyKey,
                  machineId: restock ? undefined : machineRef.current ?? undefined },
              };
            }
            if (await outbox.hasPending()) return queueMovement(request, true);
            if (!mountedRef.current || generation !== verificationGenerationRef.current) return false;
            let result;
            try {
              result = request.route === 'transaction'
                ? await mutations.transaction.mutateAsync(request.body)
                : await mutations.touchTransaction.mutateAsync({ ...request.body, expectedBeforeQuantity: compartment.stockQuantity });
            } catch (error) {
              if (!isRetryableInventoryError(error)) throw error;
              return queueMovement(request);
            }
            await completeMovement(result.transaction, restock);
            return true;
          }, async (error) => {
            if (error instanceof Error && error.message === INVENTORY_QUEUE_FULL_MESSAGE) {
              setMessage(INVENTORY_QUEUE_FULL_MESSAGE);
              setMessageKind('error');
              playInventoryTone('error');
            } else if (touchRoute) await handleTouchError(error);
            else {
              const response = (error as { response?: { status?: number; data?: { code?: string; errorCode?: string } } })?.response;
              if (response?.status === 409 && (response.data?.errorCode ?? response.data?.code) === 'INVENTORY_CONFLICT') {
                selectTag(null);
                void queryClient.invalidateQueries({ queryKey: inventoryKeys.tagsAll });
                void queryClient.invalidateQueries({ queryKey: inventoryKeys.itemsAll });
                setMessage('タグの登録が変わりました');
              } else setMessage(messageFromError(error));
              setMessageKind('error');
              playInventoryTone('error');
            }
          });
        }
      } finally {
        drainingRef.current = false;
      }
    };
  });
}
