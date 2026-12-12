import type { LocalLlmRuntimeControllerPort } from '../inference/runtime/local-llm-runtime-control.port.js';

/** Waits for the local model to be ready, but gives up as soon as the caller aborts. */
export function waitForRuntimeReady(promise: Promise<void>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

/**
 * Holds the business_hermes runtime for the caller. When the wait is aborted, the shared
 * preparation still finishes for its own lease accounting, so it is released once it does.
 */
export async function holdBusinessHermesRuntime(runtime: Pick<LocalLlmRuntimeControllerPort, 'ensureReady' | 'release'>, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const ready = runtime.ensureReady('business_hermes');
  try {
    await waitForRuntimeReady(ready, signal);
  } catch (error) {
    void ready.then(() => runtime.release('business_hermes'), () => undefined).catch(() => undefined);
    throw error;
  }
}
