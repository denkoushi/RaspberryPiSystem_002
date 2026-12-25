import { expect, it, vi } from 'vitest';
import { readPlanningBoardProcessChips } from './process-chips.js';

const { query, delta } = vi.hoisted(() => ({ query: vi.fn(), delta: vi.fn() }));
vi.mock('../../../lib/prisma.js', () => ({
  prisma: { $transaction: (run: (tx: unknown) => unknown) => run({ $queryRaw: query }) }
}));
vi.mock('./planning-source-delta.js', () => ({
  readSourceSnapshot: async () => 'snapshot',
  readSourceDelta: delta
}));
vi.mock('../policies/resource-category-policy.service.js', () => ({
  getResourceCategoryPolicy: async ({ siteKey }: { siteKey: string }) => ({
    grindingResourceCds: [siteKey], cuttingExcludedResourceCds: []
  }),
  isProductionScheduleExcludedCuttingResourceCd: () => false
}));
vi.mock('../resource-master.service.js', () => ({ getResourceNameMapByResourceCds: async () => ({}) }));
vi.mock('../progress-overview-query.service.js', () => ({ resolveProgressOverviewResourceNames: () => undefined }));

const parts = new Map(['A', 'B'].map(fseiban => [fseiban + '\0\0P', { fseiban }]));
const row = { fseiban: 'A', productNo: '', fhincd: 'P', fsigencd: '021', fkojun: '1', rowId: 'r', isCompleted: false };

async function warm(siteKey: string) {
  const read = () => readPlanningBoardProcessChips({ parts, siteKey, locationKey: siteKey });
  query.mockResolvedValue([row]);
  const initial = await read();
  query.mockClear();
  return { read, initial };
}

it('reuses both seibans without querying rows again', async () => {
  const { read, initial } = await warm('hit');
  delta.mockResolvedValueOnce({ changed: new Set() });
  expect(await read()).toEqual(initial);
  expect(query).not.toHaveBeenCalled();
});

it('reloads only the seiban with a completion change', async () => {
  const { read } = await warm('progress');
  delta.mockResolvedValueOnce({ changed: new Set(['A']) }).mockResolvedValueOnce({ changed: new Set() });
  query.mockResolvedValueOnce([{ ...row, isCompleted: true }]);
  expect((await read())['A\0\0P']).toMatchObject([{ isCompleted: true }]);
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0]![0].values).toContain('A');
  expect(query.mock.calls[0]![0].values).not.toContain('B');
});

it('reloads both seibans when the delta is unknown', async () => {
  const { read } = await warm('unknown');
  delta.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
  await read();
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0]![0].values).toEqual(expect.arrayContaining(['A', 'B']));
});

it('answers a cached request while another one is still loading', async () => {
  const { read, initial } = await warm('queue');
  delta.mockResolvedValue({ changed: new Set() });
  let release!: (rows: unknown[]) => void;
  query.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const loading = readPlanningBoardProcessChips({ parts: new Map([['C\0\0P', { fseiban: 'C' }]]), siteKey: 'queue', locationKey: 'queue' });
  await vi.waitFor(() => expect(query).toHaveBeenCalledOnce());
  expect(await read()).toEqual(initial);
  release([]);
  expect(await loading).toEqual({ 'C\0\0P': [] });
});
