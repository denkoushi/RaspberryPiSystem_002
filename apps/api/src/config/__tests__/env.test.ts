import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../env/load-dotenv.js', () => ({}));

const ORIGINAL_ENV = { ...process.env };

const loadEnvModule = async () => {
  vi.resetModules();
  return import('../env.js');
};

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.resetModules();
});

describe('env secret policy', () => {
  it('defaults grinding planning startup warmup to enabled with a 45-second delay for remaining work', async () => {
    delete process.env.GRINDING_PLANNING_BOARD_STARTUP_WARMUP_ENABLED;
    delete process.env.GRINDING_PLANNING_BOARD_STARTUP_WARMUP_DELAY_MS;
    const { env } = await loadEnvModule();
    expect(env.GRINDING_PLANNING_BOARD_STARTUP_WARMUP_ENABLED).toBe(true);
    expect(env.GRINDING_PLANNING_BOARD_STARTUP_WARMUP_DELAY_MS).toBe(45_000);
  });

  it.each([['true', true], ['false', false], [' TRUE ', true], [' FALSE ', false]])('parses grinding startup warmup flag %s', async (raw, enabled) => {
    process.env.GRINDING_PLANNING_BOARD_STARTUP_WARMUP_ENABLED = raw;
    process.env.GRINDING_PLANNING_BOARD_STARTUP_WARMUP_DELAY_MS = '60000';
    const { env } = await loadEnvModule();
    expect(env.GRINDING_PLANNING_BOARD_STARTUP_WARMUP_ENABLED).toBe(enabled);
    expect(env.GRINDING_PLANNING_BOARD_STARTUP_WARMUP_DELAY_MS).toBe(60_000);
  });

  it.each(['0', '-1', '1.5', '3600001', 'NaN'])('rejects unsafe grinding startup delay %s', async (raw) => {
    process.env.GRINDING_PLANNING_BOARD_STARTUP_WARMUP_DELAY_MS = raw;
    await expect(loadEnvModule()).rejects.toThrow(/GRINDING_PLANNING_BOARD_STARTUP_WARMUP_DELAY_MS/);
  });

  it('rejects an ambiguous grinding startup flag', async () => {
    process.env.GRINDING_PLANNING_BOARD_STARTUP_WARMUP_ENABLED = 'yes';
    await expect(loadEnvModule()).rejects.toThrow(/GRINDING_PLANNING_BOARD_STARTUP_WARMUP_ENABLED/);
  });

  it.each([['true', true], ['false', false], [' TRUE ', true], [' FALSE ', false]])(
    'parses ADMIN_MFA_REQUIRED=%s', async (raw, expected) => {
      process.env.ADMIN_MFA_REQUIRED = raw;
      const { env } = await loadEnvModule();
      expect(env.ADMIN_MFA_REQUIRED).toBe(expected);
    }
  );

  it('defaults ADMIN_MFA_REQUIRED to false', async () => {
    delete process.env.ADMIN_MFA_REQUIRED;
    const { env } = await loadEnvModule();
    expect(env.ADMIN_MFA_REQUIRED).toBe(false);
  });

  it('rejects ambiguous ADMIN_MFA_REQUIRED', async () => {
    process.env.ADMIN_MFA_REQUIRED = 'yes';
    await expect(loadEnvModule()).rejects.toThrow(/ADMIN_MFA_REQUIRED/);
  });

  it.each([
    ['true', true],
    ['1', true],
    ['false', false],
    ['0', false],
  ])('parses SIGNAGE_RENDER_ENABLED=%s strictly', async (raw, expected) => {
    process.env.SIGNAGE_RENDER_ENABLED = raw;

    const { env } = await loadEnvModule();

    expect(env.SIGNAGE_RENDER_ENABLED).toBe(expected);
  });

  it('rejects ambiguous SIGNAGE_RENDER_ENABLED values', async () => {
    process.env.SIGNAGE_RENDER_ENABLED = 'yes';

    await expect(loadEnvModule()).rejects.toThrow(/SIGNAGE_RENDER_ENABLED|boolean/i);
  });

  it('allows defaults outside production', async () => {
    process.env.NODE_ENV = 'development';
    delete process.env.JWT_ACCESS_SECRET;
    delete process.env.JWT_REFRESH_SECRET;

    await expect(loadEnvModule()).resolves.toBeDefined();
  });

  it('fails fast in production when weak secrets are used', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_ACCESS_SECRET = 'dev-access-secret-change-me';
    process.env.JWT_REFRESH_SECRET = 'dev-refresh-secret-change-me';

    await expect(loadEnvModule()).rejects.toThrow(/JWT_ACCESS_SECRET|JWT_REFRESH_SECRET/);
  });

  it('starts in production with strong secrets', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_ACCESS_SECRET = 'prod-access-secret-0123456789-abcdefghijklmnopqrstuvwxyz';
    process.env.JWT_REFRESH_SECRET = 'prod-refresh-secret-0123456789-abcdefghijklmnopqrstuvwxyz';
    process.env.DATABASE_URL = 'postgresql://raspi_app:strong-database-password@db:5432/borrow_return';

    await expect(loadEnvModule()).resolves.toBeDefined();
  });

  it.each([
    'postgresql://postgres:postgres@db:5432/borrow_return',
    'postgresql://postgres:strong-password@db:5432/borrow_return',
    'postgresql://raspi_app:@db:5432/borrow_return',
  ])('rejects an unsafe production database URL without echoing it (%s)', async (databaseUrl) => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_ACCESS_SECRET = 'prod-access-secret-0123456789-abcdefghijklmnopqrstuvwxyz';
    process.env.JWT_REFRESH_SECRET = 'prod-refresh-secret-0123456789-abcdefghijklmnopqrstuvwxyz';
    process.env.DATABASE_URL = databaseUrl;

    await expect(loadEnvModule()).rejects.toThrow(/DATABASE_URL.*dedicated non-postgres role/i);
  });

  it('fails when INFERENCE_PROVIDERS_JSON primary sharedToken mismatches LOCAL_LLM_SHARED_TOKEN', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_ACCESS_SECRET = 'prod-access-secret-0123456789-abcdefghijklmnopqrstuvwxyz';
    process.env.JWT_REFRESH_SECRET = 'prod-refresh-secret-0123456789-abcdefghijklmnopqrstuvwxyz';
    process.env.LOCAL_LLM_BASE_URL = 'http://100.118.82.72:38081';
    process.env.LOCAL_LLM_SHARED_TOKEN = 'token-a';
    process.env.LOCAL_LLM_MODEL = 'system-prod-primary';
    process.env.LOCAL_LLM_RUNTIME_MODE = 'on_demand';
    process.env.LOCAL_LLM_RUNTIME_CONTROL_START_URL = 'http://100.118.82.72:38081/start';
    process.env.LOCAL_LLM_RUNTIME_CONTROL_STOP_URL = 'http://100.118.82.72:38081/stop';
    process.env.INFERENCE_PHOTO_LABEL_PROVIDER_ID = 'dgx_primary';
    process.env.INFERENCE_DOCUMENT_SUMMARY_PROVIDER_ID = 'dgx_primary';
    process.env.INFERENCE_PROVIDERS_JSON = JSON.stringify([
      {
        id: 'dgx_primary',
        baseUrl: 'http://100.118.82.72:38081',
        sharedToken: 'token-b',
        defaultModel: 'system-prod-primary',
        timeoutMs: 60_000,
        runtimeControl: {
          mode: 'on_demand',
          startUrl: 'http://100.118.82.72:38081/start',
          stopUrl: 'http://100.118.82.72:38081/stop',
          healthBaseUrl: 'http://100.118.82.72:38081',
        },
      },
    ]);

    await expect(loadEnvModule()).rejects.toThrow(/LOCAL_LLM_SHARED_TOKEN|admin inference/);
  });

  it('fails when warm window enabled but start hour >= end hour', async () => {
    process.env.NODE_ENV = 'development';
    process.env.LOCAL_LLM_RUNTIME_WARM_WINDOW_ENABLED = 'true';
    process.env.LOCAL_LLM_RUNTIME_WARM_WINDOW_START_HOUR = '23';
    process.env.LOCAL_LLM_RUNTIME_WARM_WINDOW_END_HOUR = '7';

    await expect(loadEnvModule()).rejects.toThrow(/LOCAL_LLM_RUNTIME_WARM_WINDOW_END_HOUR/);
  });
});
