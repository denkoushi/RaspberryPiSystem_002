import { getResolvedClientKey, setClientKeyHeader } from '../../api/http';
import { setClientKeyToStorage } from '../../lib/client-key';

declare global {
  interface Window {
    GrindingPhotos?: { close(): void; requestClientKey(): void };
    __grindingClientKey?: (result: { key: string }) => void;
  }
}

export async function receiveGrindingClientKey(): Promise<void> {
  const bridge = window.GrindingPhotos;
  if (!bridge) return;
  const key = await new Promise<string>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      delete window.__grindingClientKey;
      reject(new Error('Grinding client key unavailable'));
    }, 5000);
    window.__grindingClientKey = result => {
      window.clearTimeout(timeout);
      delete window.__grindingClientKey;
      resolve(result.key.trim());
    };
    bridge.requestClientKey();
  });
  if (key) {
    setClientKeyToStorage(key);
    setClientKeyHeader(key);
  }
}

export { HAIZEN_NATIVE_ROOT, readNativeJson } from '../../api/haizenNativeLocal';

export function pushClientKeyToNative(): void {
  try {
    if (typeof window !== 'undefined' && typeof window.HaizenNative?.setClientKey === 'function') {
      window.HaizenNative.setClientKey(getResolvedClientKey());
    }
  } catch { /* Older shells and unavailable storage must not interrupt the page. */ }
}
