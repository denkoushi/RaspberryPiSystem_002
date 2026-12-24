import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { businessHermesEnvShape } from './env/business-hermes.js';

describe('business Hermes environment shape', () => {
  const schema = z.object(businessHermesEnvShape);

  it('treats blank endpoint fields as unset', () => {
    const parsed = schema.parse({ BUSINESS_HERMES_BASE_URL: '  ', BUSINESS_HERMES_API_KEY: '', BUSINESS_HERMES_MODEL: '   ' });
    expect(parsed.BUSINESS_HERMES_BASE_URL).toBeUndefined();
    expect(parsed.BUSINESS_HERMES_API_KEY).toBeUndefined();
    expect(parsed.BUSINESS_HERMES_MODEL).toBeUndefined();
  });

  it('treats a blank operation guide directory as unset and trims a configured path', () => {
    expect(schema.parse({ KIOSK_OPERATION_GUIDE_DIR: '  ' }).KIOSK_OPERATION_GUIDE_DIR).toBeUndefined();
    expect(schema.parse({ KIOSK_OPERATION_GUIDE_DIR: ' /app/docs/kiosk-operation-guide ' }).KIOSK_OPERATION_GUIDE_DIR)
      .toBe('/app/docs/kiosk-operation-guide');
  });

  it('allows a profile only for the guide endpoint', () => {
    const profile = 'https://hermes.example/p/guide_1-a';
    expect(schema.parse({ BUSINESS_HERMES_BASE_URL: profile }).BUSINESS_HERMES_BASE_URL).toBe(profile);
    expect(schema.safeParse({ BUSINESS_HERMES_BASE_URL: profile + '/' }).success).toBe(true);
    expect(schema.safeParse({ BUSINESS_HERMES_CHAT_BASE_URL: profile }).success).toBe(false);
    expect(schema.safeParse({ BUSINESS_HERMES_ANSWER_CACHE_URL: profile }).success).toBe(false);
    for (const path of ['/p/', '/p/Guide', '/p/a/b', '/p/a?x', '/p/a#x']) {
      expect(schema.safeParse({ BUSINESS_HERMES_BASE_URL: 'https://hermes.example' + path }).success).toBe(false);
    }
    expect(() => schema.parse({ BUSINESS_HERMES_BASE_URL: 'https://hermes.example/api' })).toThrow();
    expect(schema.parse({ BUSINESS_HERMES_BASE_URL: 'https://hermes.example' }).BUSINESS_HERMES_BASE_URL).toBe('https://hermes.example');
  });

  it('keeps the existing guide deadline and gives chat its independent 180s investigation default', () => {
    const parsed = schema.parse({});

    expect(parsed.BUSINESS_HERMES_TIMEOUT_MS).toBe(8_000);
    expect(parsed.BUSINESS_HERMES_CHAT_TIMEOUT_MS).toBe(180_000);
    expect(schema.parse({
      BUSINESS_HERMES_TIMEOUT_MS: '30000',
      BUSINESS_HERMES_CHAT_TIMEOUT_MS: '300000'
    })).toMatchObject({ BUSINESS_HERMES_TIMEOUT_MS: 30_000, BUSINESS_HERMES_CHAT_TIMEOUT_MS: 300_000 });
  });

  it('defaults prepared answer thinking to off and accepts only off or low', () => {
    expect(schema.parse({}).BUSINESS_HERMES_PREPARED_ANSWER_THINKING).toBe('off');
    expect(schema.parse({ BUSINESS_HERMES_PREPARED_ANSWER_THINKING: 'low' }).BUSINESS_HERMES_PREPARED_ANSWER_THINKING).toBe('low');
    expect(() => schema.parse({ BUSINESS_HERMES_PREPARED_ANSWER_THINKING: 'high' })).toThrow();
  });

  it('rejects timeout values above each contract bound', () => {
    expect(() => schema.parse({ BUSINESS_HERMES_TIMEOUT_MS: '30001' })).toThrow();
    expect(() => schema.parse({ BUSINESS_HERMES_CHAT_TIMEOUT_MS: '300001' })).toThrow();
  });
});
