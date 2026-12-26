import { afterEach, expect, it, vi } from 'vitest';
import * as policyService from '../../../../services/production-schedule/policies/resource-category-policy.service.js';
import * as names from '../../../../services/production-schedule/seiban-machine-display-names.service.js';
import * as reader from '../../../../services/production-schedule/grinding-planning-board/planning-source.js';
import * as source from '../../../../services/production-schedule/grinding-planning-board/source.js';
import * as delta from '../../../../services/production-schedule/grinding-planning-board/planning-source-delta.js';
import * as pieces from '../../../../services/production-schedule/sessaku-pieces/piece-key.js';
import { planningPlantScope, type DbClient } from '../../../../services/production-schedule/grinding-planning-board/shared.js';
import { clearPlanningSourcesForTests, preparePlanningSource, readLaneWinners } from '../../../../services/production-schedule/grinding-planning-board/planning-source-cache.js';
import { REUSABLE_PLANNING_PAYLOAD_TTL_MS } from '../../../../services/production-schedule/grinding-planning-board/state.js';

const executed = vi.fn();
const client = { $executeRaw: executed } as unknown as DbClient;
const policy = { grindingResourceCds: ['305'], cuttingExcludedResourceCds: [] };
const presence = { key: 'none', cutoff: null };
const key = { fseiban: 'A', fhincd: ' P', fsigencd: '022', fkojun: '1', productNo: ' 7' };
const scope = { resourceCds: ['021'], inboundKeys: [key, key] };
const read = () => readLaneWinners(client, 'site', [' A ', 'A'], policy, 'cutting', presence, scope);

afterEach(() => {
  vi.restoreAllMocks();
  executed.mockClear();
  clearPlanningSourcesForTests();
});

async function prepare() {
  const order = ['A'];
  vi.spyOn(policyService, 'getResourceCategoryPolicy').mockResolvedValue(policy);
  vi.spyOn(pieces, 'readSessakuPieceSets').mockResolvedValue(new Map());
  vi.spyOn(names, 'resolveSeibanMachineDisplayNamesBatched').mockResolvedValue({ machineNames: {} } as never);
  const rows = [['022', '7 '], ['022', '\t7'], ['\u3000021\t', '8']].map(([FSIGENCD, ProductNo], index) => {
    const rowData = { FSEIBAN: 'A', FHINCD: ' P', FKOJUN: '1', FSIGENCD, ProductNo };
    return { id: String(index), rowData: Object.freeze(rowData), updatedAt: null };
  });
  vi.spyOn(reader, 'readPlanningSource').mockResolvedValue({
    rows: rows.reverse(), generationToken: '', baseWhere: {} as never, details: new Map(), progressRows: []
  });
  const prepared = await preparePlanningSource({ client, category: 'cutting', siteKey: 'site', order, selected: order,
    plantScope: planningPlantScope(new Set(['999'])), snapshot: '1:1:', readOrder: 1,
    generation: { rowPresenceKey: presence.key } as Parameters<typeof preparePlanningSource>[0]['generation'] });
  prepared.retain();
  const changes = vi.spyOn(delta, 'readSourceDelta').mockResolvedValue({ tables: new Set(), changed: new Set() });
  const sql = vi.spyOn(source, 'readWinnerRowsByFseibans').mockResolvedValue([]);
  return { changes, sql, cached: rows };
}

it('reuses display rows with exact partition whitespace without duplicate inbound matches', async () => {
  const { changes, sql, cached } = await prepare();
  const rows = await read();
  expect(rows.map(row => row.id)).toEqual(['0', '2']);
  expect(rows[0]?.rowData).toBe(cached.find(row => row.id === '0')!.rowData);
  expect(sql).not.toHaveBeenCalled();
  expect(executed.mock.calls).toEqual([[['SET LOCAL jit = off']]]);
  expect(changes).toHaveBeenCalledWith(client, '1:1:', 'none', { tables: delta.sources.rowsRevision });
  changes.mockResolvedValueOnce({ changed: new Set(['A']), tables: new Set(['CsvDashboardRow']) });
  expect(await read()).toEqual([]);
  expect(await read()).toEqual(rows);
  expect(sql).toHaveBeenCalledOnce();
});

it('falls back for other plants, changed policy, expiry and missing entries', async () => {
  const { sql } = await prepare();
  await readLaneWinners(client, 'site', ['A'], policy, 'cutting', presence,
    { ...scope, inboundKeys: [{ ...key, fsigencd: '999' }] });
  vi.mocked(policyService.getResourceCategoryPolicy).mockResolvedValueOnce({ ...policy, cuttingExcludedResourceCds: ['021'] });
  await read();
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + REUSABLE_PLANNING_PAYLOAD_TTL_MS);
  await read();
  clearPlanningSourcesForTests();
  await read();
  expect(sql).toHaveBeenCalledTimes(4);
});

it('reads every seiban again when a cached one changes during the partial read', async () => {
  const { changes, sql } = await prepare();
  const load = () => readLaneWinners(client, 'site', ['A', 'B'], policy, 'cutting', presence, scope);
  await load();
  changes.mockResolvedValueOnce({ changed: new Set(), tables: new Set() })
    .mockResolvedValueOnce({ changed: new Set(['A']), tables: new Set(['CsvDashboardRow']) });
  await load();
  expect(sql.mock.calls.map(call => call[1])).toEqual([['B'], ['B'], ['A', 'B']]);
});
