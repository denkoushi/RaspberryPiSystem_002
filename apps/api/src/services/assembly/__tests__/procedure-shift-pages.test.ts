import { describe, expect, it, vi } from 'vitest';

import { shiftProcedurePages } from '../assembly-procedure-document-page-copy.js';

import type { Prisma } from '@prisma/client';

type Row = {
  assemblyProcedureDocumentId: string | null;
  kioskDocumentId?: string | null;
  pageIndex: number | null;
  templateDocumentId?: string;
};
type Where = Record<string, unknown>;

// Evaluates only the Prisma filter shapes the template-reference checks use.
function matches(row: Row, where: Where): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'OR') return (value as Where[]).some(item => matches(row, item));
    if (key === 'area' || key === 'template') {
      const procedureDocumentId = key === 'area'
        ? ((value as { template: Where }).template.procedureDocumentId)
        : (value as Where).procedureDocumentId;
      return row.templateDocumentId === procedureDocumentId;
    }
    const actual = row[key as keyof Row] ?? null;
    if (value === null || typeof value !== 'object') return actual === value;
    if (actual === null) return false;
    const range = value as { gt?: number; gte?: number; lte?: number };
    const unknown = Object.keys(range).filter(operator => !['gt', 'gte', 'lte'].includes(operator));
    if (unknown.length) throw new Error(`unsupported filter: ${unknown.join(', ')}`);
    return (range.gt === undefined || (actual as number) > range.gt)
      && (range.gte === undefined || (actual as number) >= range.gte)
      && (range.lte === undefined || (actual as number) <= range.lte);
  });
}

function shift(afterPageIndex: number, rows: { steps?: Row[]; bolts?: Row[]; checks?: Row[] }) {
  const counter = (items: Row[] = []) => ({ count: vi.fn(async ({ where }: { where: Where }) => items.filter(row => matches(row, where)).length) });
  const tx = {
    assemblyTemplateProcedureStep: counter(rows.steps),
    assemblyTemplateBolt: counter(rows.bolts),
    assemblyTemplateCheckItem: counter(rows.checks),
    assemblyProcedureDocumentPage: { findMany: vi.fn(async () => []), update: vi.fn() },
    procedureVideoLink: { findMany: vi.fn(async () => []), update: vi.fn() },
    assemblyProcedureCaptionFeedback: { updateMany: vi.fn() },
    assemblyProcedureTextFeedback: { updateMany: vi.fn() }
  };
  return shiftProcedurePages(tx as unknown as Prisma.TransactionClient, 'doc', afterPageIndex, 1, 'conflict');
}

const onPage = (pageIndex: number | null, documentId: string | null = 'doc'): Row => ({ assemblyProcedureDocumentId: documentId, pageIndex });
const unplaced = (templateDocumentId: string): Row => ({ assemblyProcedureDocumentId: null, kioskDocumentId: null, pageIndex: null, templateDocumentId });

describe('shiftProcedurePages template reference check', () => {
  it.each([
    ['step after the insert point', { steps: [onPage(2)] }],
    ['bolt after the insert point', { bolts: [onPage(2)] }],
    ['check item after the insert point', { checks: [onPage(2)] }]
  ])('rejects a %s', async (_name, rows) => {
    await expect(shift(1, rows)).rejects.toMatchObject({ statusCode: 409, message: 'conflict' });
  });

  it.each([
    ['references on or before the insert point', { steps: [onPage(1)], bolts: [onPage(0)], checks: [onPage(1)] }],
    ['references in another document', { steps: [onPage(2, 'other')], bolts: [onPage(2, 'other')], checks: [onPage(2, 'other')] }],
    ['document-wide bolts and check items when inserting after a page', { bolts: [onPage(null), unplaced('doc')], checks: [unplaced('doc')] }]
  ])('allows %s', async (_name, rows) => {
    await expect(shift(1, rows)).resolves.toBeUndefined();
  });

  it.each([
    ['a step on the first page', { steps: [onPage(0)] }],
    ['a bolt without a page', { bolts: [onPage(null)] }],
    ['an unplaced bolt of the template', { bolts: [unplaced('doc')] }],
    ['an unplaced check item of the template', { checks: [unplaced('doc')] }]
  ])('rejects inserting before the first page with %s', async (_name, rows) => {
    await expect(shift(-1, rows)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('allows inserting before the first page when only other templates are unplaced', async () => {
    await expect(shift(-1, { bolts: [unplaced('other')], checks: [unplaced('other')] })).resolves.toBeUndefined();
  });

  it('allows inserting before the first page when the template rows belong to a kiosk document', async () => {
    const kiosk = { ...unplaced('doc'), kioskDocumentId: 'kiosk' };
    await expect(shift(-1, { bolts: [kiosk], checks: [{ ...kiosk, pageIndex: 0 }] })).resolves.toBeUndefined();
  });
});
