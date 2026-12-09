import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef } from 'react';

import { setStocktakeEnabled, stocktakeErrorMessage, stocktakeTargetsQuery, type TargetList } from '../../../api/domains/stocktake';
import { isLocalLinkOffline } from '../../../features/mobile-placement/connectivity';

const queryKey = stocktakeTargetsQuery.queryKey;

/** Flips the stocktake on or off at once and saves it in the background, one save at a time, putting it back if saving fails. */
export function useStocktakeEnabled(data: Pick<TargetList, 'enabled'> | undefined, onError: (text: string) => void) {
  const client = useQueryClient();
  const saving = useRef(false);
  const enabled = data ? data.enabled !== false : undefined;

  const shown = useCallback(() => client.getQueryData(queryKey)?.enabled !== false, [client]);
  const write = useCallback((value: boolean) => {
    // Also the shelf list's light copy (same key prefix), so the badges follow at once.
    client.setQueriesData<Pick<TargetList, 'enabled'>>({ queryKey }, old => old && { ...old, enabled: value });
  }, [client]);

  // Sends whatever the screen shows until the server holds it, so a second tap while saving is not lost.
  const save = useCallback(async (saved: boolean) => {
    saving.current = true;
    try {
      for (let want = shown(); want !== saved; want = shown()) {
        try {
          saved = await setStocktakeEnabled(want);
        } catch (failure) {
          await client.cancelQueries({ queryKey });
          write(saved);
          onError(stocktakeErrorMessage(failure, '切り替えられませんでした'));
          return;
        }
        // A list read that started before the save may still carry the old value.
        await client.cancelQueries({ queryKey });
        if (shown() === want) write(saved);
      }
    } finally {
      saving.current = false;
    }
  }, [client, onError, shown, write]);

  const toggle = useCallback(async () => {
    if (enabled === undefined) return;
    if (isLocalLinkOffline()) { onError('オフラインです'); return; }
    await client.cancelQueries({ queryKey });
    const before = shown();
    write(!before);
    if (!saving.current) await save(before);
  }, [client, enabled, onError, save, shown, write]);

  return { enabled, toggle };
}
