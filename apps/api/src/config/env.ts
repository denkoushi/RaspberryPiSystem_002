import { hasSharedProductionJwtSecret } from './env/jwt-secret-warning.js';
import './env/load-dotenv.js';

import cron from 'node-cron';
import { z } from 'zod';

import { procedureManualMailDomainSchema } from '../services/assembly/procedure-manual-mail-address.js';

import { parseInferenceProvidersJsonQuiet } from '../services/inference/config/inference-providers-json.schema.js';
import { collectLocalLlmProviderAlignmentIssues } from '../services/inference/config/local-llm-env-alignment.js';
import { advisoryCheckEnvShape } from './env/advisory-check.js';
import { alertsEnvShape } from './env/alerts.js';
import { securityReviewEnvShape } from './env/security-review.js';
import { businessHermesEnvShape } from './env/business-hermes.js';
import {
  coreEnvShape,
  isUnsafeProductionDatabaseUrl,
  isWeakSecret,
  SECRET_MIN_LENGTH,
} from './env/core.js';
import { dgxResourceEnvShape } from './env/dgx-resource.js';
import { inferenceEnvShape } from './env/inference.js';
import { inspectionDrawingEnvShape } from './env/inspection-drawing.js';
import { ingestTuningEnvShape } from './env/ingest-tuning.js';
import { kioskFlagsEnvShape } from './env/kiosk-flags.js';
import { localLlmEnvShape } from './env/local-llm.js';
import { networkEnvShape } from './env/network.js';
import { procedureDocumentFeedbackEnvShape } from './env/procedure-document-feedback.js';
import { procedureVideoEnvShape } from './env/procedure-video.js';
import { procedureMaterialEnvShape } from './env/procedure-material.js';
import { photoToolEnvShape } from './env/photo-tool.js';
import { watchCameraEnvShape } from './env/watch-camera.js';
import { palletTrackingEnvShape } from './env/pallet-tracking.js';
import { signageEnvShape } from './env/signage.js';

const envSchema = z
  .object({
    ...coreEnvShape,
    ...watchCameraEnvShape,
    ...palletTrackingEnvShape,
    ...businessHermesEnvShape,
    ...securityReviewEnvShape,
    ...advisoryCheckEnvShape,
    ...signageEnvShape,
    ...networkEnvShape,
    ...alertsEnvShape,
    ...ingestTuningEnvShape,
    ...kioskFlagsEnvShape,
    ...localLlmEnvShape,
    ...dgxResourceEnvShape,
    ...inferenceEnvShape,
    ...inspectionDrawingEnvShape,
    ...photoToolEnvShape,
    LOAN_PHOTO_RETENTION_MODE: z.enum(['disabled', 'report', 'delete']).default('report'),
    LOAN_PHOTO_RETENTION_DAYS: z.coerce.number().int().min(1).max(36500).default(365),
    LOAN_PHOTO_RETENTION_BATCH_LIMIT: z.coerce.number().int().min(1).max(10000).default(500),
    ASSEMBLY_PROCEDURE_MAIL_DOMAIN: procedureManualMailDomainSchema,
    WEEKLY_SUMMARY_ENABLED: z.preprocess((value) => value === '' ? undefined : value, z.enum(['true', 'false']).default('false')),
    WEEKLY_SUMMARY_CRON: z.preprocess((value) => value === '' ? undefined : value,
      z.string().refine((value) => cron.validate(value), 'Invalid weekly summary cron').default('0 7 * * 1')),
    WEEKLY_SUMMARY_RECIPIENTS: z.string().default(''),
    ...procedureMaterialEnvShape,
    ...procedureVideoEnvShape,
    ...procedureDocumentFeedbackEnvShape,
    PROCEDURE_DOCUMENT_REVIEW_ENABLED: z.enum(['true', 'false']).default('false'),
  })
  .superRefine((value, ctx) => {
    const businessHermesFields = [
      value.BUSINESS_HERMES_BASE_URL,
      value.BUSINESS_HERMES_API_KEY,
      value.BUSINESS_HERMES_MODEL
    ];
    const configuredBusinessHermesFields = businessHermesFields.filter(Boolean).length;
    if (configuredBusinessHermesFields > 0 && configuredBusinessHermesFields < businessHermesFields.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['BUSINESS_HERMES_BASE_URL'],
        message: 'BUSINESS_HERMES_BASE_URL/API_KEY/MODEL must be configured together'
      });
    }
    if (value.LOCAL_LLM_RUNTIME_WARM_WINDOW_ENABLED) {
      if (value.LOCAL_LLM_RUNTIME_WARM_WINDOW_START_HOUR >= value.LOCAL_LLM_RUNTIME_WARM_WINDOW_END_HOUR) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['LOCAL_LLM_RUNTIME_WARM_WINDOW_END_HOUR'],
          message:
            'LOCAL_LLM_RUNTIME_WARM_WINDOW_END_HOUR must be greater than LOCAL_LLM_RUNTIME_WARM_WINDOW_START_HOUR when warm window is enabled',
        });
      }
    }

    if (value.PHOTO_TOOL_EMBEDDING_ENABLED) {
      if (!value.PHOTO_TOOL_EMBEDDING_URL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['PHOTO_TOOL_EMBEDDING_URL'],
          message: 'PHOTO_TOOL_EMBEDDING_URL is required when PHOTO_TOOL_EMBEDDING_ENABLED=true',
        });
      }
      if (!value.PHOTO_TOOL_EMBEDDING_MODEL_ID) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['PHOTO_TOOL_EMBEDDING_MODEL_ID'],
          message: 'PHOTO_TOOL_EMBEDDING_MODEL_ID is required when PHOTO_TOOL_EMBEDDING_ENABLED=true',
        });
      }
    }

    const parsedProviders = parseInferenceProvidersJsonQuiet(value.INFERENCE_PROVIDERS_JSON);
    if (parsedProviders && parsedProviders.length > 0) {
      for (const issue of collectLocalLlmProviderAlignmentIssues(parsedProviders, {
        LOCAL_LLM_BASE_URL: value.LOCAL_LLM_BASE_URL,
        LOCAL_LLM_SHARED_TOKEN: value.LOCAL_LLM_SHARED_TOKEN,
        LOCAL_LLM_MODEL: value.LOCAL_LLM_MODEL,
        LOCAL_LLM_RUNTIME_MODE: value.LOCAL_LLM_RUNTIME_MODE,
        LOCAL_LLM_RUNTIME_CONTROL_START_URL: value.LOCAL_LLM_RUNTIME_CONTROL_START_URL,
        LOCAL_LLM_RUNTIME_CONTROL_STOP_URL: value.LOCAL_LLM_RUNTIME_CONTROL_STOP_URL,
        LOCAL_LLM_RUNTIME_CONTROL_TOKEN: value.LOCAL_LLM_RUNTIME_CONTROL_TOKEN,
        INFERENCE_ADMIN_PROVIDER_ID: value.INFERENCE_ADMIN_PROVIDER_ID,
        INFERENCE_ADMIN_MODEL: value.INFERENCE_ADMIN_MODEL,
        INFERENCE_PHOTO_LABEL_PROVIDER_ID: value.INFERENCE_PHOTO_LABEL_PROVIDER_ID,
        INFERENCE_DOCUMENT_SUMMARY_PROVIDER_ID: value.INFERENCE_DOCUMENT_SUMMARY_PROVIDER_ID,
      })) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: issue.path as string[],
          message: issue.message,
        });
      }
    }

    if (value.NODE_ENV !== 'production') {
      return;
    }

    if (isWeakSecret(value.JWT_ACCESS_SECRET)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_ACCESS_SECRET'],
        message: `JWT_ACCESS_SECRET must be a strong secret (min ${SECRET_MIN_LENGTH} chars, no weak patterns) in production`,
      });
    }

    if (isWeakSecret(value.JWT_REFRESH_SECRET)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_REFRESH_SECRET'],
        message: `JWT_REFRESH_SECRET must be a strong secret (min ${SECRET_MIN_LENGTH} chars, no weak patterns) in production`,
      });
    }

    if (isUnsafeProductionDatabaseUrl(value.DATABASE_URL)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL must use a dedicated non-postgres role and a non-default password in production',
      });
    }
  });

export const env = envSchema.parse(process.env);

if (hasSharedProductionJwtSecret(env)) {
  void import('../lib/logger.js').then(({ logger }) => {
    logger.warn('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET use the same signing key');
    return import('../services/auth/jwt-secret-alert.js').then(({ notifySharedJwtSecret }) => notifySharedJwtSecret());
  }).catch(() => { console.warn('Failed to report shared JWT signing key configuration'); });
}
