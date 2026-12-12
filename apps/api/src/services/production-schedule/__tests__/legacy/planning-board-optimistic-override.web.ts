// 画面 planningBoardPageModel.ts の todayJst・addUtcDays・applyOptimisticOverride の写し。
// 戻り値の型 PlanningBoardDisplayItem は画面専用なので GrindingPlanningBoardItem に置き換えている。
import type { GrindingPlanningBoardItem, GrindingPlanningBoardOverrideItemRequest } from '@raspi-system/shared-types';

export const todayJst = () => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const values = new Map(parts.map((part) => [part.type, part.value]));
  return `${values.get('year')}-${values.get('month')}-${values.get('day')}`;
};

export function addUtcDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const value = new Date(Date.UTC(year, month - 1, day));
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function applyOptimisticOverride(
  item: GrindingPlanningBoardItem,
  request: GrindingPlanningBoardOverrideItemRequest
): GrindingPlanningBoardItem {
  const nextResource = request.resourceCd === undefined
    ? item.effectiveResourceCd
    : request.resourceCd ?? item.originalResourceCd;
  const resourceChanged = request.resourceCd !== undefined && nextResource !== item.effectiveResourceCd;

  let nextDue = item.effectiveDueDate;
  let dueChanged = false;
  if (request.due?.kind === 'date') {
    nextDue = request.due.date;
    dueChanged = nextDue !== item.effectiveDueDate;
  } else if (request.due?.kind === 'offsetDays') {
    const base = item.effectiveDueDate ?? item.originalDueDate ?? todayJst();
    nextDue = addUtcDays(base, request.due.days);
    dueChanged = nextDue !== item.effectiveDueDate;
  } else if (request.due?.kind === 'restore') {
    nextDue = item.originalDueDate;
    dueChanged = nextDue !== item.effectiveDueDate;
  }

  return {
    ...item,
    effectiveResourceCd: nextResource,
    ...(resourceChanged || request.entered === false ? { mountedResourceCd: null } : {}),
    effectiveDueDate: nextDue,
    ...(request.entered === undefined ? {} : { entered: request.entered }),
    alternateRank: request.alternateRank !== undefined ? request.alternateRank : resourceChanged || dueChanged && !item.entered ? null : item.alternateRank,
    specialDue: request.specialDue === null ? null : item.specialDue,
    ...(request.specialDue !== undefined ? { pendingSpecialDue: request.specialDue } : {})
  };
}
