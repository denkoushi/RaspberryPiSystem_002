import * as fc from 'fast-check';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { savedPlanningBoardAlternateRank } from '@raspi-system/shared-types';
import type { GrindingPlanningBoardDueRequest, GrindingPlanningBoardItem, GrindingPlanningBoardOverrideItemRequest } from '@raspi-system/shared-types';
import { ApiError } from '../../../lib/errors.js';
import { normalizeProductionScheduleResourceCd } from '../policies/resource-category-policy.service.js';
import { resolvePlanningBoardDueRequest, ymd } from '../grinding-planning-board/shared.js';
import { applyOptimisticOverride } from './legacy/planning-board-optimistic-override.web.js';

type Req = { resourceCd?: string | null; due?: GrindingPlanningBoardDueRequest; entered?: boolean; alternateRank?: number | null };
type Fixture = { original: string; override: string | null; originalDue: string | null; effectiveDue: string | null; entered: boolean; rank: number | null };

// write.ts applyOverridesInTransaction の資源・納期・順位の分岐の写し(順位に関係しない throw は省く)。
function apiAlternateRank(f: Fixture, request: Req) {
  const effective = f.override ?? f.original;
  let nextOverride = f.override, dueChanged = false;
  if (request.resourceCd !== undefined) {
    if (request.resourceCd == null) nextOverride = null;
    else {
      const candidate = normalizeProductionScheduleResourceCd(request.resourceCd);
      nextOverride = candidate === effective ? f.override : candidate === f.original ? null : candidate;
    }
  }
  if (request.due !== undefined) {
    const due = resolvePlanningBoardDueRequest({ request: request.due, currentEffectiveDueDate: f.effectiveDue, originalDueDate: f.originalDue });
    if (due !== undefined) dueChanged = (due != null ? ymd(due) : f.originalDue) !== f.effectiveDue;
  }
  const resourceChanged = request.resourceCd !== undefined && (nextOverride ?? f.original) !== effective;
  const rank = request.alternateRank !== undefined ? request.alternateRank : resourceChanged || dueChanged && !f.entered ? null : f.rank;
  return { resourceChanged, dueChanged, rank };
}

function webAlternateRank(f: Fixture, request: Req) {
  const item = { originalResourceCd: f.original, effectiveResourceCd: f.override ?? f.original, originalDueDate: f.originalDue,
    effectiveDueDate: f.effectiveDue, entered: f.entered, alternateRank: f.rank } as GrindingPlanningBoardItem;
  const next = applyOptimisticOverride(item, { itemId: 'item', itemRevision: 'rev', ...request } satisfies GrindingPlanningBoardOverrideItemRequest);
  return { resourceChanged: next.effectiveResourceCd !== item.effectiveResourceCd, dueChanged: next.effectiveDueDate !== item.effectiveDueDate, rank: next.alternateRank };
}

// Only a due date before today is skipped: the API refuses it while the screen applies it.
const tryApi = (f: Fixture, r: Req) => {
  try { return apiAlternateRank(f, r); } catch (error) { if (error instanceof ApiError && error.code === 'PAST_DUE_DATE') return undefined; throw error; }
};
const resources = ['021', '022', 'LS1'];
const dates = Array.from({ length: 11 }, (_, i) => `2026-06-${String(10 + i * 2).padStart(2, '0')}`);
const fixture = fc.record({ original: fc.constantFrom(...resources), override: fc.option(fc.constantFrom(...resources), { nil: null }),
  originalDue: fc.option(fc.constantFrom(...dates), { nil: null }), effectiveDue: fc.option(fc.constantFrom(...dates), { nil: null }),
  entered: fc.boolean(), rank: fc.option(fc.nat(5), { nil: null }) });
const due = fc.option(fc.oneof(
  fc.constantFrom(...dates).map((date): GrindingPlanningBoardDueRequest => ({ kind: 'date', date })),
  fc.integer({ min: 1, max: 40 }).map((days): GrindingPlanningBoardDueRequest => ({ kind: 'offsetDays', days })),
  fc.constant<GrindingPlanningBoardDueRequest>({ kind: 'restore' })), { nil: undefined });
const request = (resource: fc.Arbitrary<string | null | undefined>) => fc.record({ resourceCd: resource, due,
  entered: fc.option(fc.boolean(), { nil: undefined }), alternateRank: fc.option(fc.option(fc.nat(5), { nil: null }), { nil: undefined }) }, { requiredKeys: [] });
const base: Fixture = { original: '021', override: null, originalDue: '2026-06-10', effectiveDue: '2026-06-10', entered: false, rank: 3 };

beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-06-15T03:00:00Z')); });
afterAll(() => vi.useRealTimers());

it('keeps resourceChanged, dueChanged and the final rank equal on screen and API for normalized resources', () => {
  let compared = 0;
  fc.assert(fc.property(fixture, request(fc.option(fc.option(fc.constantFrom(...resources), { nil: null }), { nil: undefined })), (f, r) => {
    const api = tryApi(f, r);
    if (!api) return;
    compared += 1;
    expect(webAlternateRank(f, r)).toEqual(api);
    // The shared function now used by both sides gives the rank of the old line.
    expect(savedPlanningBoardAlternateRank({ requested: r.alternateRank, resourceChanged: api.resourceChanged, dueChanged: api.dueChanged,
      entered: f.entered, current: f.rank })).toBe(api.rank);
  }), { numRuns: 2000 });
  expect(compared).toBeGreaterThan(1000);
});

// 画面は資源CDを正規化せず比べ、API は trim と大文字化をしてから比べるため、'021' に ' 021' を送ると画面だけ「変更」になる。
it.each([' 021', '021 ', 'ls1'])('currently differs for the unnormalized resource %j', (resourceCd) => {
  const f = { ...base, original: resourceCd.trim().toUpperCase() };
  const api = apiAlternateRank(f, { resourceCd });
  const web = webAlternateRank(f, { resourceCd });
  expect(api).toEqual({ resourceChanged: false, dueChanged: false, rank: 3 });
  expect(web).toEqual({ resourceChanged: true, dueChanged: false, rank: null });
});

it('restores a rank only when changing resources', () => {
  const common = { requested: undefined, current: 3, entered: false, dueChanged: false, restoreRank: 8 };
  expect(savedPlanningBoardAlternateRank({ ...common, resourceChanged: true })).toBe(8);
  expect(savedPlanningBoardAlternateRank({ ...common, resourceChanged: false })).toBe(3);
});
