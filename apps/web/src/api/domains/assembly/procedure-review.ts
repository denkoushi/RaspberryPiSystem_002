import {
  procedureDocumentReviewResponseSchema,
  type ProcedureDocumentReviewOutcome,
  type ProcedureDocumentReviewRequest
} from '@raspi-system/shared-types';

import { api } from '../../http';

import { procedureEditHeaders } from './shared';

function reviewPath(id: string) {
  return `/assembly/procedure-documents/${encodeURIComponent(id)}/review`;
}

export async function getProcedureReview(id: string, params: Omit<ProcedureDocumentReviewRequest, 'expectedEditVersion'>, signal: AbortSignal) {
  const { data } = await api.get(reviewPath(id), { params, signal });
  return procedureDocumentReviewResponseSchema.parse(data).review;
}

export async function requestProcedureReview(id: string, body: ProcedureDocumentReviewRequest, token: string | null | undefined, signal: AbortSignal) {
  const { data } = await api.post(reviewPath(id), body, { ...procedureEditHeaders(token), signal, timeout: 210_000 });
  return procedureDocumentReviewResponseSchema.parse(data).review;
}

export async function recordProcedureReviewOutcome(id: string, itemId: string, body: ProcedureDocumentReviewOutcome, token?: string | null) {
  await api.post(`${reviewPath(id)}/items/${encodeURIComponent(itemId)}/outcome`, body, procedureEditHeaders(token));
}
