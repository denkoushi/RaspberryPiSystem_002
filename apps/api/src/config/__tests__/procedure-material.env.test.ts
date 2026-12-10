import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { procedureMaterialEnvShape } from '../env/procedure-material.js';

const schema = z.object(procedureMaterialEnvShape);
describe('procedure material image description configuration', () => {
  it('uses safe defaults and parses an explicit disabled flag', () => {
    expect(schema.parse({})).toEqual({ ASSEMBLY_PROCEDURE_TERM_LEARNING_ENABLED: 'true', ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED: 'false',
      PROCEDURE_MATERIAL_IMAGE_DESCRIPTION_ENABLED: true,
      PROCEDURE_MATERIAL_IMAGE_DESCRIPTION_CRON: '*/5 * * * *', PROCEDURE_MATERIAL_IMAGE_DESCRIPTION_BATCH_SIZE: 3,
      PROCEDURE_MATERIAL_SPLIT_SUGGESTION_ENABLED: false, PROCEDURE_MATERIAL_SPLIT_SUGGESTION_TIMEOUT_MS: 20000 });
    expect(schema.parse({ PROCEDURE_MATERIAL_IMAGE_DESCRIPTION_ENABLED: 'false' }).PROCEDURE_MATERIAL_IMAGE_DESCRIPTION_ENABLED).toBe(false);
  });
  it('requires an explicit true to enable photo process generation', () => {
    expect(schema.parse({ ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED: 'true' }).ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED).toBe('true');
    expect(schema.safeParse({ ASSEMBLY_PHOTO_PROCESS_SUGGESTION_ENABLED: 'yes' }).success).toBe(false);
  });
  it('parses the term learning flag and rejects invalid values', () => {
    expect(schema.parse({ ASSEMBLY_PROCEDURE_TERM_LEARNING_ENABLED: 'false' }).ASSEMBLY_PROCEDURE_TERM_LEARNING_ENABLED).toBe('false');
    expect(schema.safeParse({ ASSEMBLY_PROCEDURE_TERM_LEARNING_ENABLED: 'yes' }).success).toBe(false);
  });
  it('accepts the split flag, optional key and timeout boundaries', () => {
    expect(schema.parse({ PROCEDURE_MATERIAL_SPLIT_SUGGESTION_ENABLED: ' TRUE ', TYPESAFE_API_KEY: 'test-key' }))
      .toMatchObject({ PROCEDURE_MATERIAL_SPLIT_SUGGESTION_ENABLED: true, TYPESAFE_API_KEY: 'test-key' });
    for (const value of ['1000', '60000']) expect(schema.safeParse({ PROCEDURE_MATERIAL_SPLIT_SUGGESTION_TIMEOUT_MS: value }).success).toBe(true);
  });
  it.each(['999', '60001', '1000.5', 'invalid'])('rejects invalid split timeout %s', value => {
    expect(schema.safeParse({ PROCEDURE_MATERIAL_SPLIT_SUGGESTION_TIMEOUT_MS: value }).success).toBe(false);
  });
  it.each(['0', '21', '1.5', 'invalid'])('rejects invalid batch size %s', value => {
    expect(schema.safeParse({ PROCEDURE_MATERIAL_IMAGE_DESCRIPTION_BATCH_SIZE: value }).success).toBe(false);
  });
});
