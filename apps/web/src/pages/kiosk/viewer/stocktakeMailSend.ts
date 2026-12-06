import { useSyncExternalStore } from 'react';

import { mailStocktakePdf, stocktakeErrorMessage } from '../../../api/domains/stocktake';

import type { StocktakeMailScope } from '@raspi-system/slip-match-core';

// The mail is made and sent by the server in the background of the screen.
// The state lives outside React so leaving the tab neither stops the send nor loses its failure.
type State = { sending: boolean; sent: number; error?: string };

const listeners = new Set<() => void>();
let state: State = { sending: false, sent: 0 };

function set(next: State) {
  state = next;
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useStocktakeMailSend() {
  return useSyncExternalStore(subscribe, () => state);
}

export function clearStocktakeMailError() {
  if (state.error) set({ ...state, error: undefined });
}

export function startStocktakeMail(localPart: string, scope: StocktakeMailScope) {
  if (state.sending) return;
  set({ ...state, sending: true, error: undefined });
  void mailStocktakePdf(localPart, scope).then(
    () => set({ sending: false, sent: state.sent + 1 }),
    failure => set({ ...state, sending: false, error: stocktakeErrorMessage(failure, '送信できませんでした') })
  );
}
