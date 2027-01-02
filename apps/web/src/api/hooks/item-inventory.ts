import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';

import { inventoryPlantKey, useInventoryPlant } from '../../features/kiosk/inventory/inventoryPlant';
import { captureSetupPinSession, sendSetupRequest } from '../../features/kiosk/inventory/setup/setupPinSession';
import {
  setInventoryReorderPoint, setInventoryOrdered, restockInventoryCompartment,
  getInventoryDashboard, getInventoryValueVariants, mergeInventoryValueVariants, dismissInventoryValueVariants,
  addInventoryToolFieldValue,
  cancelInventoryTransaction,
  bindInventoryCompartment,
  correctInventoryStock,
  createInventoryDrawer,
  createInventoryUnit,
  createInventoryShelf,
  deleteInventoryItem,
  deleteInventoryDrawer,
  deleteInventoryShelf,
  deleteInventoryTag,
  dismissInventoryImport,
  restoreInventoryImport,
  deleteInventoryImportPhoto,
  deleteInventoryItemPhoto,
  deleteInventoryToolFieldValue,
  getInventoryHistory,
  getInventoryImports,
  getInventoryImportSummaries,
  getInventoryImportMessages,
  getInventoryItems,
  getInventoryMachines,
  getInventoryLocations,
  getInventoryMachineOptionalDepartments,
  setInventoryDepartmentMachineRequired,
  getInventoryTags,
  getInventoryToolFieldOptions,
  getInventoryToolFieldValues,
  getInventoryUnits,
  ingestInventoryMail,
  moveInventoryCompartment,
  processInventoryTransaction,
  processInventoryTouchTransaction,
  renameInventoryArea,
  renameInventoryToolFieldValue,
  registerInventoryImport,
  registerInventoryQuantityTag,
  registerInventoryRestockTag,
  rotateInventoryImportPhoto,
  rotateInventoryItemPhoto,
  reorderInventoryImportPhotos,
  reorderInventoryItemPhotos,
  retryInventoryImportMessage,
  setInventoryImportMessageDismissed,
  replaceInventoryItemTag,
  resolveInventoryTag,
  resolveInventoryLabelNumber,
  suggestInventoryToolFields,
  setInventoryItemUnit,
  updateInventoryItemDetails,
  type InventoryMovementTransaction,
  type InventoryImport,
  type InventoryItem,
  type InventoryOptionField,
} from '../client';
import { inventoryKeys, itemInventoryQueryKeys } from '../queryKeys/itemInventory';

import type { InventoryToolScope } from '@raspi-system/shared-types';

export function useInventoryItems(enabled = true, catalog = false) {
  const plant = useInventoryPlant();
  const key = inventoryPlantKey(inventoryKeys.itemsAll, plant);
  return useQuery({ queryKey: catalog ? [...key, 'catalog'] : key, queryFn: () => catalog ? getInventoryItems(plant, true) : getInventoryItems(plant), enabled });
}
export function useInventoryMachineOptionalDepartments() { return useQuery({ queryKey: inventoryKeys.machineOptionalDepartmentsAll, queryFn: getInventoryMachineOptionalDepartments }); }
export function useInventoryLocations() {
  const plant = useInventoryPlant();
  return useQuery({ queryKey: inventoryPlantKey(inventoryKeys.locationsAll, plant), queryFn: () => getInventoryLocations(plant) });
}
export function useInventoryToolFieldOptions(enabled = true, scope: InventoryToolScope = 'default') { return useQuery({ queryKey: [...inventoryKeys.toolFieldOptionsAll, scope], queryFn: () => getInventoryToolFieldOptions(scope), enabled }); }
export function useInventoryToolFieldValues(accessPassword: string, enabled = true, setup = false, scope: InventoryToolScope = 'default') {
  const session = useMemo(() => setup ? captureSetupPinSession(accessPassword) : null, [accessPassword, setup]);
  return useQuery({ queryKey: [...(session ? itemInventoryQueryKeys.toolFieldValuesSetup(session.generation) : inventoryKeys.toolFieldValuesAll), scope], queryFn: () => session ? sendSetupRequest(session, () => getInventoryToolFieldValues(accessPassword, scope)) : getInventoryToolFieldValues(accessPassword, scope), enabled });
}
export function useInventoryUnits() { return useQuery({ queryKey: inventoryKeys.unitsAll, queryFn: getInventoryUnits }); }
export function useInventoryTags(refetchInterval?: number, enabled = true) {
  const plant = useInventoryPlant();
  return useQuery({ queryKey: inventoryPlantKey(inventoryKeys.tagsAll, plant), queryFn: () => getInventoryTags(plant), refetchInterval, enabled });
}
export function useInventoryImportSummaries() {
  const plant = useInventoryPlant();
  // Mail is ingested every five minutes; a kiosk left on the list picks new candidates up.
  return useQuery({ queryKey: inventoryPlantKey(inventoryKeys.importSummariesAll, plant), queryFn: () => getInventoryImportSummaries(plant), refetchInterval: 60_000 });
}
export function useInventoryImports(accessPassword?: string, setup = false) {
  const plant = useInventoryPlant();
  const session = useMemo(() => setup ? captureSetupPinSession(accessPassword ?? '') : null, [accessPassword, setup]);
  return useQuery({
    queryKey: inventoryPlantKey(session ? itemInventoryQueryKeys.importsSetup(session.generation) : inventoryKeys.importsAll, plant),
    queryFn: () => session ? sendSetupRequest(session, () => getInventoryImports(accessPassword, plant)) : getInventoryImports(accessPassword, plant)
  });
}
export function useInventoryImportMessages(accessPassword?: string, setup = false) {
  const plant = useInventoryPlant();
  const session = useMemo(() => setup ? captureSetupPinSession(accessPassword ?? '') : null, [accessPassword, setup]);
  return useQuery({
    queryKey: inventoryPlantKey(session ? itemInventoryQueryKeys.importMessagesSetup(session.generation) : inventoryKeys.importMessagesAll, plant),
    queryFn: () => session ? sendSetupRequest(session, () => getInventoryImportMessages(accessPassword, plant)) : getInventoryImportMessages(accessPassword, plant)
  });
}
export function useInventoryHistory() {
  const plant = useInventoryPlant();
  return useQuery({ queryKey: inventoryPlantKey(inventoryKeys.historyAll, plant), queryFn: () => getInventoryHistory(100, undefined, plant) });
}
export function useInventoryCompartmentHistory(compartmentId: string | null, limit = 3) {
  const plant = useInventoryPlant();
  return useQuery({
    queryKey: inventoryPlantKey(itemInventoryQueryKeys.compartmentHistory(compartmentId, limit), plant),
    queryFn: () => getInventoryHistory(limit, compartmentId ?? undefined, plant),
    enabled: Boolean(compartmentId),
  });
}
export function useResolvedInventoryTag(uid: string, enabled = true) {
  const plant = useInventoryPlant();
  return useQuery({ queryKey: inventoryPlantKey(itemInventoryQueryKeys.tag(uid), plant), queryFn: () => resolveInventoryTag(uid, plant), enabled: enabled && Boolean(uid), staleTime: 30000 });
}

export function useResolvedInventoryLabelNumber(labelNumber: string, enabled = true) {
  const plant = useInventoryPlant();
  return useQuery({ queryKey: inventoryPlantKey(itemInventoryQueryKeys.label(labelNumber), plant), queryFn: () => resolveInventoryLabelNumber(labelNumber, plant), enabled: enabled && Boolean(labelNumber), retry: false });
}

function invalidateInventory(queryClient: ReturnType<typeof useQueryClient>) {
  for (const [name, key] of Object.entries(inventoryKeys)) {
    if (name !== 'machinesAll') void queryClient.invalidateQueries({ queryKey: key });
  }
}

export function useInventoryMutations(accessPassword?: string, setup = false) {
  const plant = useInventoryPlant();
  const session = useMemo(() => setup ? captureSetupPinSession(accessPassword ?? '') : null, [accessPassword, setup]);
  const send = <T,>(request: () => Promise<T>) => session ? sendSetupRequest(session, request) : request();
  const queryClient = useQueryClient();
  const itemsKey = [...inventoryPlantKey(inventoryKeys.itemsAll, plant), ...(setup ? ['catalog'] : [])];
  const importsKey = inventoryPlantKey(session ? itemInventoryQueryKeys.importsSetup(session.generation) : inventoryKeys.importsAll, plant);
  const invalidate = () => invalidateInventory(queryClient);
  const invalidateStock = () => {
    for (const key of [inventoryKeys.historyAll, inventoryKeys.locationsAll, inventoryKeys.tagsAll]) void queryClient.invalidateQueries({ queryKey: key });
  };
  const updateStock = ({ transaction }: { transaction: InventoryMovementTransaction }) => {
    queryClient.setQueriesData<InventoryItem[]>({ queryKey: inventoryKeys.itemsAll }, (items) => items?.map((item) => ({
      ...item,
      compartments: item.compartments.map((compartment) => compartment.id === transaction.compartmentId ? {
        ...compartment,
        stockQuantity: transaction.afterQuantity,
        reorderedAt: compartment.reorderPoint == null || transaction.afterQuantity > compartment.reorderPoint ? null : compartment.reorderedAt,
        ...(transaction.action === 'ISSUE' ? { lastIssuedAt: transaction.createdAt } : {}),
      } : compartment),
    })));
    invalidateStock();
  };
  return {
    mergeValueVariants: useMutation({ mutationFn: (input: Parameters<typeof mergeInventoryValueVariants>[0]) => send(() => mergeInventoryValueVariants(input, accessPassword ?? '')), onSuccess: invalidate }),
    dismissValueVariants: useMutation({ mutationFn: (input: Parameters<typeof dismissInventoryValueVariants>[0]) => send(() => dismissInventoryValueVariants(input, accessPassword ?? '')), onSuccess: invalidate }),
    ingest: useMutation({ mutationFn: ingestInventoryMail, onSuccess: invalidate }),
    dismissImportMessage: useMutation({ mutationFn: ({ id, dismissed }: { id: string; dismissed: boolean }) => send(() => setInventoryImportMessageDismissed(id, dismissed, accessPassword, plant)), onSuccess: invalidate }),
    retryImport: useMutation({ mutationFn: (id: string) => send(() => retryInventoryImportMessage(id, accessPassword)), onSuccess: invalidate }),
    deleteImportPhoto: useMutation({
      mutationFn: ({ payloadId, photoId }: { payloadId: string; photoId: string }) => send(() => deleteInventoryImportPhoto(payloadId, photoId, accessPassword)),
      onMutate: async ({ payloadId, photoId }) => {
        await queryClient.cancelQueries({ queryKey: importsKey });
        const previous = queryClient.getQueryData<InventoryImport[]>(importsKey);
        queryClient.setQueryData<InventoryImport[]>(importsKey, (current) => current?.map((entry) => (
          entry.id === payloadId ? { ...entry, photos: entry.photos.filter((photo) => photo.id !== photoId).map((photo, index) => ({ ...photo, photoIndex: index + 1 })) } : entry
        )));
        return { previous };
      },
      onError: (_error, _variables, context) => {
        if (context?.previous) queryClient.setQueryData(importsKey, context.previous);
      },
      onSettled: () => { void queryClient.invalidateQueries({ queryKey: importsKey }); },
    }),
    rotateImportPhoto: useMutation({
      mutationFn: ({ payloadId, photoId }: { payloadId: string; photoId: string }) => send(() => rotateInventoryImportPhoto(payloadId, photoId, accessPassword)),
      onSettled: () => { void queryClient.invalidateQueries({ queryKey: importsKey }); },
    }),
    reorderImportPhotos: useMutation({
      mutationFn: ({ payloadId, photoIds }: { payloadId: string; photoIds: string[] }) => send(() => reorderInventoryImportPhotos(payloadId, photoIds, accessPassword)),
      onMutate: async ({ payloadId, photoIds }) => {
        await queryClient.cancelQueries({ queryKey: importsKey });
        const previous = queryClient.getQueryData<InventoryImport[]>(importsKey);
        queryClient.setQueryData<InventoryImport[]>(importsKey, (current) => current?.map((entry) => {
          if (entry.id !== payloadId) return entry;
          const photosById = new Map(entry.photos.map((photo) => [photo.id, photo]));
          if (photoIds.length !== entry.photos.length || new Set(photoIds).size !== entry.photos.length || photoIds.some((id) => !photosById.has(id))) return entry;
          return { ...entry, photos: photoIds.map((id, index) => ({ ...photosById.get(id)!, photoIndex: index + 1 })) };
        }));
        return { previous };
      },
      onError: (_error, _variables, context) => {
        if (context?.previous) queryClient.setQueryData(importsKey, context.previous);
      },
      onSettled: () => { void queryClient.invalidateQueries({ queryKey: importsKey }); },
    }),
    deleteItemPhoto: useMutation({
      mutationFn: ({ itemId, photoId }: { itemId: string; photoId: string }) => send(() => deleteInventoryItemPhoto(itemId, photoId, accessPassword)),
      onMutate: async ({ itemId, photoId }) => {
        await queryClient.cancelQueries({ queryKey: inventoryKeys.itemsAll });
        const previous = queryClient.getQueryData<InventoryItem[]>(itemsKey);
        queryClient.setQueryData<InventoryItem[]>(itemsKey, (current) => current?.map((item) => (
          item.id === itemId ? { ...item, photos: item.photos.filter((photo) => photo.id !== photoId).map((photo, index) => ({ ...photo, photoIndex: index + 1 })) } : item
        )));
        return { previous };
      },
      onError: (_error, _variables, context) => {
        if (context?.previous) queryClient.setQueryData(itemsKey, context.previous);
      },
      onSettled: () => { void queryClient.invalidateQueries({ queryKey: inventoryKeys.itemsAll }); },
    }),
    deleteItem: useMutation({ mutationFn: (itemId: string) => send(() => deleteInventoryItem(itemId, accessPassword, plant)), onSuccess: invalidate }),
    rotateItemPhoto: useMutation({
      mutationFn: ({ itemId, photoId }: { itemId: string; photoId: string }) => send(() => rotateInventoryItemPhoto(itemId, photoId, accessPassword)),
      onSettled: () => { void queryClient.invalidateQueries({ queryKey: inventoryKeys.itemsAll }); },
    }),
    reorderItemPhotos: useMutation({
      mutationFn: ({ itemId, photoIds }: { itemId: string; photoIds: string[] }) => send(() => reorderInventoryItemPhotos(itemId, photoIds, accessPassword)),
      onMutate: async ({ itemId, photoIds }) => {
        await queryClient.cancelQueries({ queryKey: inventoryKeys.itemsAll });
        const previous = queryClient.getQueryData<InventoryItem[]>(itemsKey);
        queryClient.setQueryData<InventoryItem[]>(itemsKey, (current) => current?.map((item) => {
          if (item.id !== itemId) return item;
          const photosById = new Map(item.photos.map((photo) => [photo.id, photo]));
          if (photoIds.length !== item.photos.length || new Set(photoIds).size !== item.photos.length || photoIds.some((id) => !photosById.has(id))) return item;
          return { ...item, photos: photoIds.map((id, index) => ({ ...photosById.get(id)!, photoIndex: index + 1 })) };
        }));
        return { previous };
      },
      onError: (_error, _variables, context) => {
        if (context?.previous) queryClient.setQueryData(itemsKey, context.previous);
      },
      onSettled: () => { void queryClient.invalidateQueries({ queryKey: inventoryKeys.itemsAll }); },
    }),
    suggestToolFields: useMutation({ mutationFn: (input: Parameters<typeof suggestInventoryToolFields>[0]) => send(() => suggestInventoryToolFields(input, accessPassword)) }),
    registerImport: useMutation({ mutationFn: ({ id, input }: { id: string; input: Parameters<typeof registerInventoryImport>[1] }) => send(() => registerInventoryImport(id, input, accessPassword, plant)), onSuccess: invalidate }),
    dismissImport: useMutation({ mutationFn: (id: string) => send(() => dismissInventoryImport(id, accessPassword)), onSuccess: invalidate }),
    restoreImport: useMutation({ mutationFn: (id: string) => send(() => restoreInventoryImport(id, accessPassword)), onSuccess: async () => { invalidate(); await queryClient.invalidateQueries({ queryKey: importsKey }); } }),
    deleteDrawer: useMutation({ mutationFn: (id: string) => send(() => deleteInventoryDrawer(id, accessPassword, plant)), onSuccess: invalidate }),
    deleteShelf: useMutation({ mutationFn: (id: string) => send(() => deleteInventoryShelf(id, accessPassword, plant)), onSuccess: invalidate }),
    deleteTag: useMutation({ mutationFn: (id: string) => send(() => deleteInventoryTag(id, accessPassword, plant)), onSuccess: invalidate }),
    bindCompartment: useMutation({ mutationFn: (input: Parameters<typeof bindInventoryCompartment>[0]) => send(() => bindInventoryCompartment(input, accessPassword, plant)), onSuccess: invalidate }),
    createShelf: useMutation({ mutationFn: (input: Parameters<typeof createInventoryShelf>[0]) => send(() => createInventoryShelf({ ...input, plant }, accessPassword)), onSuccess: invalidate }),
    setDepartmentMachineRequired: useMutation({ mutationFn: (input: Parameters<typeof setInventoryDepartmentMachineRequired>[0]) => send(() => setInventoryDepartmentMachineRequired(input, accessPassword)), onSuccess: () => queryClient.invalidateQueries({ queryKey: inventoryKeys.machineOptionalDepartmentsAll }) }),
    renameArea: useMutation({ mutationFn: ({ from, to }: { from: string; to: string }) => send(() => renameInventoryArea(from, to, accessPassword, plant)), onSuccess: invalidate }),
    createDrawer: useMutation({ mutationFn: (input: Parameters<typeof createInventoryDrawer>[0]) => send(() => createInventoryDrawer(input, accessPassword, plant)), onSuccess: invalidate }),
    quantityTag: useMutation({ mutationFn: (input: Parameters<typeof registerInventoryQuantityTag>[0]) => send(() => registerInventoryQuantityTag(input, accessPassword)), onSuccess: invalidate }),
    restockTag: useMutation({ mutationFn: (uid: string) => send(() => registerInventoryRestockTag(uid, accessPassword)), onSuccess: invalidate }),
    transaction: useMutation({ mutationFn: processInventoryTransaction, onSuccess: updateStock }),
    touchTransaction: useMutation({ mutationFn: processInventoryTouchTransaction, onSuccess: updateStock }),
    cancel: useMutation({ mutationFn: (id: string) => send(() => cancelInventoryTransaction(id, accessPassword, plant)), onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: inventoryKeys.itemsAll });
      invalidateStock();
    } }),
    correction: useMutation({
      mutationFn: (input: Parameters<typeof correctInventoryStock>[0]) => send(() => correctInventoryStock(input, accessPassword, plant)),
      onSuccess: updateStock,
      onError: (error) => {
        if ((error as { response?: { status?: number } } | null)?.response?.status === 409) {
          void queryClient.invalidateQueries({ queryKey: inventoryKeys.itemsAll });
        }
      },
    }),
    setReorderPoint: useMutation({ mutationFn: ({ id, reorderPoint }: { id: string; reorderPoint: number | null }) => send(() => setInventoryReorderPoint(id, reorderPoint, accessPassword, plant)), onSuccess: invalidate }),
    setOrdered: useMutation({ mutationFn: ({ id, ordered }: { id: string; ordered: boolean }) => send(() => setInventoryOrdered(id, ordered, accessPassword, plant)), onSuccess: invalidate }),
    restock: useMutation({ mutationFn: (input: Parameters<typeof restockInventoryCompartment>[0]) => send(() => restockInventoryCompartment(input, accessPassword, plant)), onSuccess: invalidate }),
    move: useMutation({ mutationFn: ({ id, drawerId }: { id: string; drawerId: string }) => send(() => moveInventoryCompartment(id, drawerId, accessPassword, plant)), onSuccess: invalidate }),
    addToolFieldValue: useMutation({
      mutationFn: ({ field, value, scope = 'default' }: { scope?: InventoryToolScope; field: InventoryOptionField; value: string }) => send(() => addInventoryToolFieldValue(field, value, accessPassword, scope)),
      onSuccess: invalidate,
    }),
    renameToolFieldValue: useMutation({
      mutationFn: ({ field, from, to, scope = 'default' }: { scope?: InventoryToolScope; field: InventoryOptionField; from: string; to: string }) => send(() => renameInventoryToolFieldValue(field, from, to, accessPassword, scope)),
      onSuccess: invalidate,
    }),
    deleteToolFieldValue: useMutation({
      mutationFn: ({ field, value, scope = 'default' }: { scope?: InventoryToolScope; field: InventoryOptionField; value: string }) => send(() => deleteInventoryToolFieldValue(field, value, accessPassword, scope)),
      onSuccess: invalidate,
    }),
    createUnit: useMutation({ mutationFn: (name: string) => send(() => createInventoryUnit(name, accessPassword)), onSuccess: invalidate }),
    setItemUnit: useMutation({ mutationFn: ({ itemId, unit }: { itemId: string; unit: string | null }) => send(() => setInventoryItemUnit(itemId, unit, accessPassword)), onSuccess: invalidate }),
    updateItemDetails: useMutation({
      mutationFn: ({ itemId, details }: { itemId: string; details: Partial<Record<InventoryOptionField, string>> & { unitPrice?: number | null } }) => send(() => updateInventoryItemDetails(itemId, details, accessPassword)),
      onSuccess: invalidate,
    }),
    replaceTag: useMutation({ mutationFn: ({ id, uid }: { id: string; uid: string }) => send(() => replaceInventoryItemTag(id, uid, accessPassword, plant)), onSuccess: invalidate }),
  };
}

export function useInventoryDashboard(weeks: number, machine: string | undefined, accessPassword?: string) {
  const plant = useInventoryPlant();
  return useQuery({ queryKey: inventoryPlantKey(itemInventoryQueryKeys.dashboard(weeks, machine), plant), placeholderData: previous => previous,
    queryFn: () => getInventoryDashboard(weeks, machine, accessPassword, plant) });
}
export function useInventoryValueVariants(accessPassword?: string, scope: InventoryToolScope = 'default') {
  return useQuery({ queryKey: [...inventoryKeys.variantsAll, scope],
    queryFn: () => getInventoryValueVariants(accessPassword, scope) });
}

export function useInventoryMachines() {
  const plant = useInventoryPlant();
  return useQuery({ queryKey: inventoryPlantKey(inventoryKeys.machinesAll, plant), queryFn: () => getInventoryMachines(plant) });
}
