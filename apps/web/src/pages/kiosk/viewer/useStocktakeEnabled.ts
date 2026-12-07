import { useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';

import { setStocktakeEnabled, stocktakeErrorMessage, stocktakeTargetsQuery, type TargetList } from '../../../api/domains/stocktake';

const queryKey = stocktakeTargetsQuery.queryKey;

/** Flips the stocktake on or off at once and saves it in the background, putting it back if saving fails. */
export function useStocktakeEnabled(data: TargetList | undefined, onError: (text: string) => void) {
  const client = useQueryClient();
  const saving = useRef(false);
  const enabled = data ? data.enabled !== false : undefined;

  function write(value: boolean) {
    client.setQueryData(queryKey, old => old && { ...old, enabled: value });
  }

  async function toggle() {
    if (enabled === undefined || saving.current) return;
    if (navigator.onLine === false) { onError('オフラインです'); return; }
    const next = !enabled;
    saving.current = true;
    try {
      await client.cancelQueries({ queryKey });
      write(next);
      void setStocktakeEnabled(next).then(saved => write(saved), failure => {
        if (client.getQueryData(queryKey)?.enabled === next) write(!next);
        onError(stocktakeErrorMessage(failure, '切り替えられませんでした'));
      }).finally(() => { saving.current = false; });
    } catch (failure) {
      saving.current = false;
      throw failure;
    }
  }

  return { enabled, toggle };
}
