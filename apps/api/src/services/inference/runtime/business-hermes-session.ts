import { getLocalLlmRuntimeController } from './get-local-llm-runtime-controller.js';

/**
 * Starts the business_hermes runtime on first use and releases it once at the end.
 * In background mode, or when a test port is injected, the runtime is not touched.
 */
export function createBusinessHermesSession(options: { skip: boolean }) {
  let runtime: ReturnType<typeof getLocalLlmRuntimeController> | undefined;
  let ready = false;
  return {
    async ensureReady() {
      if (options.skip || ready) return;
      runtime ??= getLocalLlmRuntimeController();
      await runtime.ensureReady('business_hermes');
      ready = true;
    },
    async release() {
      if (!ready) return;
      ready = false;
      await runtime?.release('business_hermes');
    },
  };
}
