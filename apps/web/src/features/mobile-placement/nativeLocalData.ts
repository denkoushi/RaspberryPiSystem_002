import { getResolvedClientKey } from '../../api/http';

export { HAIZEN_NATIVE_ROOT, readNativeJson } from '../../api/haizenNativeLocal';

export function pushClientKeyToNative(): void {
  try {
    if (typeof window !== 'undefined' && typeof window.HaizenNative?.setClientKey === 'function') {
      window.HaizenNative.setClientKey(getResolvedClientKey());
    }
  } catch { /* Older shells and unavailable storage must not interrupt the page. */ }
}
