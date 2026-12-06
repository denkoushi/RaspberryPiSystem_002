import { mailStocktakePdf, stocktakeErrorMessage } from '../../../api/domains/stocktake';

import { createViewerStore } from './viewerStore';

import type { StocktakeMailScope } from '@raspi-system/slip-match-core';

// The mail is made and sent by the server in the background of the screen.
// The state lives outside React so leaving the tab neither stops the send nor loses its failure.
type State = { sending: boolean; sent: number; error?: string };

const store = createViewerStore<State>({ sending: false, sent: 0 });
const { set } = store;

export function useStocktakeMailSend() {
  return store.use();
}

export function clearStocktakeMailError() {
  if (store.get().error) set({ ...store.get(), error: undefined });
}

export function startStocktakeMail(localPart: string, scope: StocktakeMailScope) {
  if (store.get().sending) return;
  set({ ...store.get(), sending: true, error: undefined });
  void mailStocktakePdf(localPart, scope).then(
    () => set({ sending: false, sent: store.get().sent + 1 }),
    failure => set({ ...store.get(), sending: false, error: stocktakeErrorMessage(failure, '送信できませんでした') })
  );
}
