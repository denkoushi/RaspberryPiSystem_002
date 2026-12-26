/** Remembers in this terminal whether an outbox has records, so a kiosk screen can tell without opening its database. */
export function createOutboxPresence(key: string) {
  const listeners = new Set<() => void>();
  let fallback: boolean | undefined;

  function has() {
    if (fallback !== undefined) return fallback;
    try {
      return localStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  }

  return {
    has,
    set(hasRecords: boolean) {
      const previous = has();
      try {
        if (hasRecords) localStorage.setItem(key, '1');
        else localStorage.removeItem(key);
        fallback = undefined;
      } catch {
        // Keep replay active in this tab even if storage writes are blocked.
        fallback = hasRecords;
      }
      if (previous !== hasRecords) listeners.forEach(listener => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }
  };
}
