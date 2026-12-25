import { expect, it, vi } from 'vitest';
import { readPlanningBoardProcessChips } from './process-chips.js';

const { query, delta, taken } = vi.hoisted(() => ({ query: vi.fn(), delta: vi.fn(), taken: { count: 0 } }));
vi.mock('../../../lib/prisma.js', () => ({
  prisma: { $transaction: (run: (tx: unknown) => unknown) => run({ $queryRaw: query }) }
}));
vi.mock('./planning-source-delta.js', () => ({
  readSourceSnapshot: async () => `snapshot ${taken.count += 1}`,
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

const parts = new Map(['A', 'B'].map(fseiban => [fseiban + '\0\0P', { fseiban, productNo: '', fhincd: 'P' }]));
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
  const loading = readPlanningBoardProcessChips({ parts: new Map([['C\0\0P', { fseiban: 'C', productNo: '', fhincd: 'P' }]]), siteKey: 'queue', locationKey: 'queue' });
  await vi.waitFor(() => expect(query).toHaveBeenCalledOnce());
  expect(await read()).toEqual(initial);
  release([]);
  expect(await loading).toEqual({ 'C\0\0P': [] });
});

it('reads only the parts it has not read yet, also within a cached seiban', async () => {
  const { read, initial } = await warm('parts');
  delta.mockResolvedValue({ changed: new Set() });
  query.mockResolvedValueOnce([{ ...row, fhincd: 'Q', rowId: 'q' }]);
  const more = new Map([...parts, ['A\0\0Q', { fseiban: 'A', productNo: '', fhincd: 'Q' }]]);
  expect(await readPlanningBoardProcessChips({ parts: more, siteKey: 'parts', locationKey: 'parts' }))
    .toEqual({ ...initial, 'A\0\0Q': [{ rowId: 'q', resourceCd: '021', isCompleted: false }] });
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0]![0].values).toContain('Q');
  expect(query.mock.calls[0]![0].values).not.toContain('P');
  expect(await read()).toEqual(initial);
  expect(query).toHaveBeenCalledTimes(1);
});

it.each([
  { name: 'keeps the chips of both', since: undefined, reads: 0 },
  { name: 'does not keep chips that changed after they were read', since: 'D', reads: 1 }
])('loads two requests side by side and $name', async ({ since, reads }) => {
  const siteKey = `together ${since}`;
  await warm(siteKey);
  delta.mockReset().mockResolvedValue({ changed: new Set() });
  const only = (fseiban: string) => readPlanningBoardProcessChips({
    parts: new Map([[fseiban + '\0\0P', { fseiban, productNo: '', fhincd: 'P' }]]), siteKey, locationKey: siteKey
  });
  const release: ((rows: unknown[]) => void)[] = [];
  query.mockReset().mockImplementation(() => new Promise(resolve => { release.push(resolve); }));
  const first = only('C'), second = only('D');
  await vi.waitFor(() => expect(release).toHaveLength(2));
  release[0]!([{ ...row, fseiban: 'C' }]);
  await first;
  if (since) delta.mockResolvedValueOnce({ changed: new Set([since]) });
  release[1]!([{ ...row, fseiban: 'D' }]);
  expect((await second)['D\0\0P']).toHaveLength(1);
  query.mockReset().mockResolvedValue([{ ...row, fseiban: 'D', isCompleted: true }]);
  expect((await only('C'))['C\0\0P']).toMatchObject([{ isCompleted: false }]);
  expect(query).not.toHaveBeenCalled();
  expect((await only('D'))['D\0\0P']).toMatchObject([{ isCompleted: Boolean(since) }]);
  expect(query).toHaveBeenCalledTimes(reads);
});

it.each(['fails', 'finishes after the cache advanced again'])('answers but keeps no chips when the check %s', async (how) => {
  await warm(how);
  delta.mockReset().mockResolvedValue({ changed: new Set() });
  const only = (fseiban: string) => readPlanningBoardProcessChips({
    parts: new Map([[fseiban + '\0\0P', { fseiban, productNo: '', fhincd: 'P' }]]), siteKey: how, locationKey: how
  });
  let release!: (rows: unknown[]) => void;
  query.mockReset().mockImplementationOnce(() => new Promise(resolve => { release = resolve; })).mockResolvedValue([]);
  const slow = only('D');
  await vi.waitFor(() => expect(query).toHaveBeenCalledOnce());
  await only('C');
  let check = () => {};
  delta.mockClear();
  if (how === 'fails') delta.mockRejectedValueOnce(new Error('timeout'));
  else delta.mockReturnValueOnce(new Promise(resolve => { check = () => resolve({ changed: new Set() }); }));
  release([{ ...row, fseiban: 'D' }]);
  await vi.waitFor(() => expect(delta).toHaveBeenCalledOnce());
  await only('E');
  check();
  expect((await slow)['D\0\0P']).toHaveLength(1);
  query.mockClear();
  await only('D');
  expect(query).toHaveBeenCalledOnce();
});
