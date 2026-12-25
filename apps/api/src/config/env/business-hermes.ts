import { z } from 'zod';

const optionalTrimmed = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().min(1).optional()
);

const optionalHermesBaseUrl = (allowProfile = false) => z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().url().optional()
).superRefine((value, ctx) => {
  if (!value) return;
  const parsed = new URL(value);
  const isProfile = allowProfile && /^\/p\/[a-z0-9_-]+\/?$/.test(parsed.pathname);
  const hasSuffix = allowProfile ? /[?#]/.test(value) : parsed.search || parsed.hash;
  if ((parsed.pathname !== '/' && !isProfile) || hasSuffix) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid Hermes endpoint path, query or fragment' });
  }
});

export const businessHermesEnvShape = {
  /** 業務用途専用HermesのOpenAI互換API。Private Pi5/LocalLLM設定とは別管理。 */
  BUSINESS_HERMES_PROVIDER: z.enum(['dgx', 'openai']).default('dgx'),
  BUSINESS_HERMES_BASE_URL: optionalHermesBaseUrl(true),
  BUSINESS_HERMES_API_KEY: optionalTrimmed,
  BUSINESS_HERMES_MODEL: optionalTrimmed,
  // Native consultation Responses may perform multiple read-only tool calls.
  // Keep their bounded investigation deadline separate from the short guide deadline.
  BUSINESS_HERMES_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(8_000),
  BUSINESS_HERMES_CHAT_TIMEOUT_MS: z.coerce.number().int().min(500).max(300_000).default(180_000),
  /** Dedicated native Responses/MCP Hermes instance for consultation cases. */
  BUSINESS_HERMES_CHAT_BASE_URL: optionalHermesBaseUrl(),
  BUSINESS_HERMES_CHAT_API_KEY: optionalTrimmed,
  BUSINESS_HERMES_CHAT_MODEL: optionalTrimmed,
  /** Internal read-only MCP service token; unset disables the MCP surface. */
  BUSINESS_HERMES_MCP_API_KEY: optionalTrimmed,
  /** Optional private GPTCache reader; unset preserves the existing chat path. */
  BUSINESS_HERMES_ANSWER_CACHE_URL: optionalHermesBaseUrl(),
  BUSINESS_HERMES_ANSWER_CACHE_TOKEN: optionalTrimmed,
  BUSINESS_HERMES_NIGHTLY_ENABLED: z.enum(['true', 'false']).default('false'),
  BUSINESS_HERMES_BACKGROUND_ENABLED: z.enum(['true', 'false']).default('false'),
  /** Thinking for answers grounded in a user-selected source; 'off' disables model reasoning. */
  BUSINESS_HERMES_PREPARED_ANSWER_THINKING: z.enum(['off', 'low']).default('off'),
  BUSINESS_HERMES_NIGHTLY_DATA_DIR: optionalTrimmed,
  /** Directory of docs/kiosk-operation-guide inside the image; unset hides the system_operation_guide source. */
  KIOSK_OPERATION_GUIDE_DIR: optionalTrimmed,
} as const;
