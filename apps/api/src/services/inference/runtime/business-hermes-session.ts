import { getLocalLlmRuntimeController } from './get-local-llm-runtime-controller.js';

/**
 * Starts the business_hermes runtime on first use and releases it once at the end.
 * In background mode, or when a test port is injected, the runtime is not touched.
 */
export function createBusinessHermesSession(options: { skip: boolean }) {
  // Some environments (and tests) run without a runtime controller; treat that as nothing to start.
  let runtime: ReturnType<typeof getLocalLlmRuntimeController> | null | undefined;
  let ready = false;
  return {
    async ensureReady() {
      if (options.skip || ready) return;
      runtime ??= getLocalLlmRuntimeController();
      if (!runtime) return;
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
