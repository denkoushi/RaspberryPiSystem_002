import { expect, it, vi } from 'vitest';

import { InferenceDeferredError } from '../../inference/ports/text-completion.port.js';

const ensureReady = vi.hoisted(() => vi.fn());
vi.mock('../../../config/env.js', () => ({ env: { LOCAL_LLM_RUNTIME_MODE: 'on_demand', LOG_LEVEL: 'silent' } }));
vi.mock('../../inference/inference-runtime.js', () => ({
  getInferenceRuntime: () => ({ getAdminLocalLlmRuntimeConfig: () => ({ configured: true }) }),
}));
vi.mock('../../inference/runtime/get-local-llm-runtime-controller.js', () => ({
  getLocalLlmRuntimeController: () => ({ ensureReady, release: vi.fn() }),
}));

it('tells the admin chat that the DGX is in other use', async () => {
  const { withAdminConsoleChatOnDemandRuntime } = await import('../local-llm-on-demand-runtime.js');
  ensureReady.mockRejectedValueOnce(new InferenceDeferredError());
  const run = vi.fn();
  await expect(withAdminConsoleChatOnDemandRuntime(run)).rejects.toMatchObject({
    statusCode: 503, code: 'DGX_IN_OTHER_USE', message: 'AI は別の用途で使用中です。まもなく再開します。',
  });
  expect(run).not.toHaveBeenCalled();
});
