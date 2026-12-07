import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';

import {
  createStocktakeTarget, deleteStocktakeTarget, findStocktakePart, setStocktakePart, setStocktakeShelf,
  setStocktakeSlip, stocktakeErrorMessage, viewerStocktakeRequest, viewerStocktakeTargetsQuery
} from '../../../api/domains/stocktake';
import { isLocalLinkOffline } from '../../../features/mobile-placement/connectivity';
import { updateStocktakeTargetsCache } from '../../../features/stocktake/stocktakeCache';

import { clearStocktakeCountError, useStocktakeCountSave } from './stocktakeCountSaves';
import { clearStocktakeMailError, useStocktakeMailSend } from './stocktakeMailSend';
import { clearStocktakePhotoError, useStocktakePhotoUploads } from './stocktakePhotoUploads';

import type { StocktakePart, StocktakeTargetDto } from '@raspi-system/slip-match-core';

const queryKey = viewerStocktakeTargetsQuery.queryKey;

export function useViewerStocktakeRecord(targets: StocktakeTargetDto[], onNotice: (text: string) => void) {
  const client = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [picker, setPicker] = useState<'shelf' | 'part' | null>(null);
  const [scan, setScan] = useState<'next' | 'link' | null>(null);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const target = targets.find(record => record.id === selectedId);
  const photoError = useStocktakePhotoUploads().error;
  const countError = useStocktakeCountSave().error;
  const mailError = useStocktakeMailSend().error;

  function open(id: string | null, nextPicker: typeof picker = null) {
    setSelectedId(id);
    setPicker(nextPicker);
  }

  async function run(fallback: string, operation: () => Promise<void>) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(undefined);
    clearStocktakePhotoError();
    clearStocktakeCountError();
    try {
      if (isLocalLinkOffline()) {
        setError('オフラインです');
        return;
      }
      await client.cancelQueries({ queryKey });
      await operation();
    } catch (failure) {
      setError(stocktakeErrorMessage(failure, fallback));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  async function updateTargets(update: (records: StocktakeTargetDto[]) => StocktakeTargetDto[]) {
    // A polling request may have started while the save was in flight.
    await client.cancelQueries({ queryKey });
    updateStocktakeTargetsCache(client, update);
  }

  function saveTarget(saved: StocktakeTargetDto) {
    return updateTargets(records => records.some(record => record.id === saved.id)
      ? records.map(record => record.id === saved.id ? saved : record)
      : [...records, saved]);
  }

  // Only the count: a shelf or part saved meanwhile stays as the cache has it.
  function mergeCount(saved: StocktakeTargetDto) {
    return updateTargets(records => records.map(record => record.id === saved.id
      ? { ...record, countedQuantity: saved.countedQuantity, updatedAt: saved.updatedAt } : record));
  }

  async function recordPart(input?: Parameters<typeof createStocktakeTarget>[0]) {
    const saved = await createStocktakeTarget(input, viewerStocktakeRequest('create'));
    await saveTarget(saved);
    open(saved.id, 'shelf');
  }

  function beginRecord(part?: Pick<StocktakePart, 'fseiban' | 'fhincd'>) {
    void run('記録を始められません', async () => {
      await recordPart(part);
      if (!part) onNotice('票なしで記録を始めました');
    });
  }

  function scanSlip(raw: string) {
    const mode = scan;
    if (!mode) return;
    setScan(null);
    setPicker(null);
    void run('票を読み取れません', async () => {
      const found = await findStocktakePart(raw, viewerStocktakeRequest('read'));
      const slip = found.kind ? { kind: found.kind, raw } : undefined;
      if (mode === 'link') {
        if (!target) return;
        await saveTarget(await setStocktakePart(target.id, found.part, viewerStocktakeRequest()));
        if (slip) {
          await saveTarget(await setStocktakeSlip(target.id, slip.kind, slip.raw, true, viewerStocktakeRequest()));
        }
        await client.fetchQuery({ ...viewerStocktakeTargetsQuery, staleTime: 0 });
        onNotice('部品を決めました');
      } else if (found.targetIds.length) {
        if (found.targetIds.some(id => !targets.some(record => record.id === id))) {
          await client.fetchQuery({ ...viewerStocktakeTargetsQuery, staleTime: 0 });
        }
        const id = found.targetIds[0];
        if (slip) {
          await saveTarget(await setStocktakeSlip(id, slip.kind, slip.raw, true, viewerStocktakeRequest()));
        }
        open(id);
        onNotice('記録済みの部品です');
      } else {
        const { fseiban, fhincd } = found.part;
        await recordPart({ fseiban, fhincd, slip });
      }
    });
  }

  function pickShelf(code: string) {
    if (!target) return;
    setPicker(null);
    void run('棚を保存できません', async () => {
      await saveTarget(await setStocktakeShelf(target.id, code, viewerStocktakeRequest()));
      // A blank record of the same part may have been merged away.
      await client.fetchQuery({ ...viewerStocktakeTargetsQuery, staleTime: 0 });
    });
  }

  function pickPart(part: StocktakePart) {
    if (!target) return;
    setPicker(null);
    void run('部品を決められません', async () => {
      await saveTarget(await setStocktakePart(target.id, part, viewerStocktakeRequest()));
      // Other shelves of this part may have been recorded on another device.
      await client.fetchQuery({ ...viewerStocktakeTargetsQuery, staleTime: 0 });
      onNotice('部品を決めました');
    });
  }

  function remove() {
    if (!target) return;
    void run('記録を消せません', async () => {
      await deleteStocktakeTarget(target.id, viewerStocktakeRequest());
      await updateTargets(records => records.filter(record => record.id !== target.id));
      open(null);
    });
  }

  return { target, picker, setPicker, scan, setScan, scanSlip, busy, error: error ?? photoError ?? countError ?? mailError,
    clearError: () => { setError(undefined); clearStocktakePhotoError(); clearStocktakeCountError(); clearStocktakeMailError(); },
    open, beginRecord, pickShelf, pickPart, run, saveTarget, updateTargets, mergeCount, remove };
}
