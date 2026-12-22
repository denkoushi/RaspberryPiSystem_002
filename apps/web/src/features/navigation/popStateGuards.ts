type PopStateGuard = (event: PopStateEvent) => void;

const guards = new Set<PopStateGuard>();

function runGuards(event: PopStateEvent) {
  for (const guard of [...guards]) {
    guard(event);
    // stopImmediatePropagation された後は、window の受け手と同じく残りを呼ばない。
    if (event.cancelBubble) return;
  }
}

/**
 * Chromium は window の popstate を capture 指定に関係なく登録順に配る。
 * BrowserRouter より先に動かすため、最初の render より前に呼ぶ(main.tsx)。
 */
export function installPopStateGuards(): void {
  window.addEventListener('popstate', runGuards);
}

/** ルーターへ渡さない戻る・進むは、guard の中で stopImmediatePropagation する。戻り値で解除する。 */
export function addPopStateGuard(guard: PopStateGuard): () => void {
  guards.add(guard);
  return () => {
    guards.delete(guard);
  };
}
