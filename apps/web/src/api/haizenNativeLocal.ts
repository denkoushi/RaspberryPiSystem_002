/** Paths the Android app answers from its own storage; they never reach the network. */
export const HAIZEN_NATIVE_ROOT = '/__haizen-native';

// The timeout also covers reading the body, so snapshots get the web downloader's budget.
export async function readNativeJson<T>(
  path: string, timeoutMs: number, decode: (response: Response) => Promise<T> = response => response.json()
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error('Native local data unavailable');
    return await decode(response);
  } finally { clearTimeout(timeout); }
}
