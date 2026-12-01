import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { PlanningBoardChainStrip } from './gantt/PlanningBoardChainStrip';
import { PlanningBoardNonconformitiesContext, planningBoardNonconformities } from './planningBoardNonconformities';

import type { SelfInspectionNonconformity } from '../../../api/domains/self-inspection-nonconformities';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const nc = (id: string, process?: SelfInspectionNonconformity['process']): SelfInspectionNonconformity => ({
  id, process, discoveredOn: null, originDepartmentName: null, remarks: null, nonconformityContent: `fixture-${id}`,
  dispositionContent: null, correctiveContent1: null, correctiveContent2: null, partName: null, machineName: null
});
const map = new Map([['PART', [nc('g', 'grinding'), nc('c', 'cutting'), nc('u', 'unknown'), nc('n')]]]);
const ids = (resourceCd: string) => planningBoardNonconformities(map, 'part', resourceCd).map(({ id }) => id);

describe('planningBoardNonconformities', () => {
  it('drops only the opposite process for each resource kind', () => {
    expect(ids('305')).toEqual(['g', 'u', 'n']);
    expect(ids('021')).toEqual(['c', 'u', 'n']);
  });

  it.each(['未設定', '10', 'MSZ'])('keeps everything for %s, which is neither grinding nor cutting', (resourceCd) => {
    expect(ids(resourceCd)).toEqual(['g', 'c', 'u', 'n']);
  });

  it('is empty for an unknown part or when only the opposite process exists', () => {
    expect(planningBoardNonconformities(map, 'other', '021')).toEqual([]);
    expect(planningBoardNonconformities(new Map([['PART', [nc('g', 'grinding')]]]), 'part', '021')).toEqual([]);
  });
});

it('chain strip content follows the given resource', () => {
  const item = (itemId: string) => ({ itemId, fseiban: 'S1', fhincd: 'PART', fhinmei: 'fixture', processOrder: itemId, isCompleted: false }) as unknown as GrindingPlanningBoardItem;
  const bars = [{ item: item('a'), resource: '021' }, { item: item('b'), resource: '305' }];
  const strip = (resourceCd: string) => <QueryClientProvider client={new QueryClient()}><PlanningBoardNonconformitiesContext.Provider value={map}>
    <PlanningBoardChainStrip bottom={0} selectedItemIds={new Set()} bars={bars} resourceNameMap={{}} currentItemId={null} nonconformityResourceCd={resourceCd} onStep={vi.fn()} onClose={vi.fn()} />
  </PlanningBoardNonconformitiesContext.Provider></QueryClientProvider>;
  const { unmount } = render(strip('021'));
  fireEvent.click(screen.getByRole('button', { name: '不適合情報（3件）' }));
  expect(screen.getByRole('region', { name: '不適合情報' })).not.toHaveTextContent('fixture-g');
  unmount();
  render(strip('305'));
  fireEvent.click(screen.getByRole('button', { name: '不適合情報（3件）' }));
  expect(screen.getByRole('region', { name: '不適合情報' })).not.toHaveTextContent('fixture-c');
});
