import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  clearKioskPalletVisualizationPallet,
  deleteKioskPalletVisualizationItem,
  getKioskPalletVisualizationBoard,
  getResolvedClientKey,
  type PalletVisualizationItemDto,
} from '../../../api/client';
import { palletVisualizationQueryKeys } from '../../../api/queryKeys/palletVisualization';
import { useKeyboardWedgeScan } from '../../barcode-scan/useKeyboardWedgeScan';
import { useSerialBarcodeStream } from '../../barcode-scan/useSerialBarcodeStream';

import { usePalletOfflineQueue } from './offline/usePalletOfflineQueue';
import { PALLET_VIZ_SELECTED_MACHINE_LS_KEY } from './palletVisualizationStorage';
import { mapPalletVisualizationDtoToListItem } from './palletVizListItemMapping';

import type { PalletRequest } from './offline/palletQueueRequest';
import type { PalletVizListItem } from './palletVizListItem';

type PalletTarget = Pick<PalletRequest, 'machineCd' | 'palletNo' | 'clientKey'>;

function mapItemsToListItems(items: PalletVisualizationItemDto[]): PalletVizListItem[] {
  return items.map(mapPalletVisualizationDtoToListItem);
}

type ApiErrorPayload = {
  message?: string;
  errorCode?: string;
};

function resolveMutationError(error: unknown): string | null {
  if (!error) return null;
  if (isAxiosError(error)) {
    const data = error.response?.data as ApiErrorPayload | undefined;
    if (typeof data?.message === 'string' && data.message.trim()) {
      return data.message;
    }
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return null;
}

export const __testables = {
  resolveMutationError,
};

export type UsePalletVisualizationControllerOptions = {
  clientKey?: string;
  /** false のときキーボードウェッジを張らない（テスト等） */
  enableKeyboardWedge?: boolean;
  /** false のときシリアル( barcode-agent )WebSocket を張らない（テスト等） */
  enableSerialBarcodeStream?: boolean;
};

/**
 * キオスクパレット可視化の取得・選択状態・mutation・ウェッジ入力をまとめる。
 * UI（本画面 / 埋め込み）から API 詳細を隠し、単一責務で再利用する。
 */
export function usePalletVisualizationController(options?: UsePalletVisualizationControllerOptions) {
  const clientKey = options?.clientKey ?? getResolvedClientKey();
  const enableKeyboardWedge = options?.enableKeyboardWedge !== false;
  const enableSerialBarcodeStream = options?.enableSerialBarcodeStream !== false;
  const queryClient = useQueryClient();
  const offline = usePalletOfflineQueue();

  const boardQuery = useQuery({
    queryKey: palletVisualizationQueryKeys.kioskBoard(clientKey),
    queryFn: () => getKioskPalletVisualizationBoard(clientKey),
    refetchInterval: 15_000,
  });

  const machines = useMemo(() => boardQuery.data?.machines ?? [], [boardQuery.data?.machines]);

  const [selectedCd, setSelectedCd] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    return window.localStorage.getItem(PALLET_VIZ_SELECTED_MACHINE_LS_KEY) ?? '';
  });
  const [palletNo, setPalletNo] = useState(1);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [scanOpen, setScanOpen] = useState(false);

  useEffect(() => {
    if (machines.length === 0) return;
    const exists = machines.some((m) => m.machineCd === selectedCd);
    if (!selectedCd || !exists) {
      const next = machines[0]?.machineCd ?? '';
      setSelectedCd(next);
      if (typeof window !== 'undefined' && next) {
        window.localStorage.setItem(PALLET_VIZ_SELECTED_MACHINE_LS_KEY, next);
      }
    }
  }, [machines, selectedCd]);

  const currentMachine = useMemo(
    () => machines.find((m) => m.machineCd === selectedCd),
    [machines, selectedCd]
  );

  useEffect(() => {
    if (!currentMachine) return;
    const maxP = currentMachine.palletCount;
    setPalletNo((n) => {
      if (n > maxP) return maxP;
      if (n < 1) return 1;
      return n;
    });
  }, [currentMachine]);

  const selectMachine = useCallback((cd: string) => {
    setSelectedCd(cd);
    setSelectedItemId(null);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(PALLET_VIZ_SELECTED_MACHINE_LS_KEY, cd);
    }
  }, []);

  const currentPallet = useMemo(
    () => currentMachine?.pallets.find((p) => p.palletNo === palletNo),
    [currentMachine, palletNo]
  );

  const listItems = useMemo(
    () => mapItemsToListItems(currentPallet?.items ?? []),
    [currentPallet?.items]
  );

  const invalidateBoard = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: palletVisualizationQueryKeys.kioskBoard(clientKey) });
  }, [queryClient, clientKey]);

  // オフライン保留中に画面が切り替わっても、送信とエラー表示は操作時の対象を使う。
  const currentTarget = useCallback((no = palletNo): PalletTarget => ({
    machineCd: selectedCd, palletNo: no, clientKey,
  }), [selectedCd, palletNo, clientKey]);
  const addMutation = useMutation({
    mutationFn: ({ barcode, clientKey, ...pallet }: PalletTarget & { barcode: string }) =>
      offline.submit({
        route: 'add', ...pallet, clientKey,
        body: { ...pallet, manufacturingOrderBarcodeRaw: barcode },
      }),
    onSuccess: () => {
      void invalidateBoard();
    },
  });

  const onItemChanged = (_: unknown, { itemId }: { itemId: string }) => {
    setSelectedItemId(current => current === itemId ? null : current);
    invalidateBoard();
  };
  const replaceMutation = useMutation({
    mutationFn: ({ barcode, ...target }: PalletTarget & { itemId: string; barcode: string }) =>
      offline.submit({ route: 'replace', ...target, body: { manufacturingOrderBarcodeRaw: barcode } }),
    onSuccess: onItemChanged,
  });

  const deleteMutation = useMutation({
    mutationFn: ({ itemId, clientKey }: PalletTarget & { itemId: string }) => deleteKioskPalletVisualizationItem(itemId, clientKey),
    onSuccess: onItemChanged,
  });

  const clearMutation = useMutation({
    mutationFn: ({ machineCd, palletNo, clientKey }: PalletTarget) => clearKioskPalletVisualizationPallet(machineCd, palletNo, clientKey),
    onSuccess: () => {
      void invalidateBoard();
    },
  });

  const applyBarcode = useCallback(
    (raw: string, options?: { palletNo?: number }) => {
      const barcode = raw.trim();
      if (!barcode) return;
      if (selectedItemId) {
        replaceMutation.mutate({ ...currentTarget(), itemId: selectedItemId, barcode });
      } else {
        addMutation.mutate({ ...currentTarget(options?.palletNo), barcode });
      }
    },
    [selectedItemId, addMutation, replaceMutation, currentTarget]
  );

  const addBarcodeToPallet = useCallback(
    (raw: string, palletNoOverride: number) => {
      const barcode = raw.trim();
      if (!barcode) return;
      addMutation.mutate({ ...currentTarget(palletNoOverride), barcode });
    },
    [addMutation, currentTarget]
  );

  const handleScanSuccess = useCallback(
    (text: string) => {
      setScanOpen(false);
      applyBarcode(text);
    },
    [applyBarcode]
  );

  const busy =
    addMutation.isPending ||
    replaceMutation.isPending ||
    deleteMutation.isPending ||
    clearMutation.isPending;

  const barcodeInputActive = !scanOpen && !busy && Boolean(selectedCd);

  useKeyboardWedgeScan({
    active: enableKeyboardWedge && barcodeInputActive,
    onScan: applyBarcode,
  });

  useSerialBarcodeStream(enableSerialBarcodeStream && barcodeInputActive, applyBarcode);

  const handlePalletNoChange = useCallback((n: number) => {
    setPalletNo(n);
    setSelectedItemId(null);
  }, []);

  const toggleItemSelection = useCallback((id: string) => {
    setSelectedItemId((prev) => (prev === id ? null : id));
  }, []);

  const hasPendingRequests = offline.records.some(record => record.status === 'pending' && record.machineCd === selectedCd && record.palletNo === palletNo);

  const deleteSelectedItem = useCallback(() => {
    if (!hasPendingRequests && selectedItemId) deleteMutation.mutate({ ...currentTarget(), itemId: selectedItemId });
  }, [selectedItemId, deleteMutation, hasPendingRequests, currentTarget]);

  const clearCurrentPallet = useCallback(() => {
    if (hasPendingRequests) return;
    // 消した項目を選んだままにすると、次の読み取りが上書きになって失敗する。
    setSelectedItemId(null);
    clearMutation.mutate(currentTarget());
  }, [clearMutation, hasPendingRequests, currentTarget]);

  const latest = [addMutation, replaceMutation, deleteMutation, clearMutation]
    .reduce((prev, next) => next.submittedAt > prev.submittedAt ? next : prev);
  const mutationError = latest.variables?.machineCd === selectedCd && latest.variables.palletNo === palletNo
    ? resolveMutationError(latest.error)
    : null;

  return {
    clientKey,
    hasPendingRequests,
    offlineMessage: offline.message,
    boardQuery,
    machines,
    selectedMachineCd: selectedCd,
    selectMachine,
    palletNo,
    setPalletNo: handlePalletNoChange,
    selectedItemId,
    setSelectedItemId,
    toggleItemSelection,
    currentMachine,
    listItems,
    scanOpen,
    setScanOpen,
    applyBarcode,
    addBarcodeToPallet,
    handleScanSuccess,
    busy,
    deleteSelectedItem,
    clearCurrentPallet,
    mutationError,
    phoneMutationError: mutationError,
  };
}
