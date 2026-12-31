import { GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE, boardHeaders, type BoardRequestId , ProductionSchedulePlant, GrindingPlanningBoardTestBarAction, GrindingPlanningBoardTestBarPartCandidatesResponse, GrindingPlanningBoardTestBarCreateRequest, GrindingPlanningBoardTestBarMutationRequest, GrindingPlanningBoardTestBarMutationResponse ,
  SessakuPieceOpsConfigureRequest, SessakuPieceOpsClearRequest, SessakuPieceOpSplitRequest, SessakuPieceOpMergeRequest, SessakuPiecesAutoUnitSplitResponse, SessakuPieceOpCompletionRequest, SessakuPiecesSplitRequest, SessakuPiecesMergeRequest, SessakuPieceCompletionRequest, SessakuPiecesMutationResponse,
  GrindingPlanningBoardFirstProcessArrivalRequest,
  GrindingPlanningBoardFirstProcessArrivalResponse,
  GrindingPlanningBoardArrivalRequest,
  GrindingPlanningBoardArrivalResponse,
  GrindingPlanningBoardProcessChipsRequest,
  GrindingPlanningBoardProcessChipsResponse,
  GrindingPlanningBoardProcessChipsUnchangedResponse,
  GrindingPlanningBoardResourceMinutesResponse,
  GrindingPlanningBoardResourceMinutesSourceRequest,
  GrindingPlanningBoardResourcePartMinutesRequest,
  GrindingPlanningBoardResourceCapacityRequest,
  GrindingPlanningBoardResourceCapacityResponse,
  GrindingPlanningBoardCategory,
  GrindingPlanningBoardItem,
  GrindingPlanningBoardScheduleSource,
  GrindingPlanningBoardOverridesResponse, GrindingPlanningBoardPlacementsRequest,
  GrindingPlanningBoardResponse,
  GrindingPlanningBoardLoadResponse,
  GrindingPlanningBoardChangesRequest, GrindingPlanningBoardChangesResponse,
  GrindingPlanningBoardView,
  GrindingPlanningBoardOverridesRequest,
  GrindingPlanningBoardMountTimingRequest,
  GrindingPlanningBoardMountTimingResponse,
  GrindingPlanningBoardRankRequest,
  GrindingPlanningBoardRankResponse,
  GrindingPlanningBoardResourceOrderRequest,
  GrindingPlanningBoardResourceMoveRequest,
  GrindingPlanningBoardResourceMoveResponse,
  GrindingPlanningBoardResourceOrderBulkRequest,
  GrindingPlanningBoardPinsRequest,
  GrindingPlanningBoardResourceOrderResponse,
  GrindingPlanningBoardSeibanOrderRequest,
  GrindingPlanningBoardSeibanChecksRequest,
  GrindingPlanningBoardSeibanChecksResponse,
  GrindingPlanningBoardDueScopeRequest,
  GrindingPlanningBoardDueScopeSnapshot, GrindingPlanningBoardDueScopeResponse,
  GrindingPlanningBoardSeibanCandidatesResponse
} from '@raspi-system/shared-types';

import { compressJsonBody, type CompressedJsonRequest } from '../../compressJsonBody';
import { api, getResolvedClientKey } from '../../http';

import { resourceOrderBody } from './planning-board-resource-order';



// Progressive queries can overlap. Share both slots across reads and keep merge order stable.
let activeChipRequests = 0;
const chipWaiters: (() => void)[] = [];
type ChipParts = GrindingPlanningBoardProcessChipsRequest['parts'];
type ChipReply = GrindingPlanningBoardProcessChipsResponse | GrindingPlanningBoardProcessChipsUnchangedResponse;
type ChipBatch = { chipsByPartKey: GrindingPlanningBoardProcessChipsResponse['chipsByPartKey']; version?: string };
// Last full answer per 1,000 parts, and the merged results of the last two part lists. One added part shifts every later batch,
// so keep only the batches those results use; otherwise each import leaves a whole set behind.
const chipBatches = new Map<string, ChipBatch>();
const CHIP_RESULT_LIMIT = 2;
const chipResults = new Map<string, { versions: string; result: GrindingPlanningBoardProcessChipsResponse }>();
function remember<T>(cache: Map<string, T>, key: string, value: T, limit: number) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > limit) cache.delete(cache.keys().next().value!);
}
export const isUnchanged = (reply: ChipReply): reply is GrindingPlanningBoardProcessChipsUnchangedResponse => 'unchanged' in reply && reply.unchanged === true;
export async function readPlanningBoardChipBatches(parts: ChipParts, scheduleSource: GrindingPlanningBoardScheduleSource | undefined, request: (packed: CompressedJsonRequest<GrindingPlanningBoardProcessChipsRequest>) => Promise<ChipReply>) {
  const batches: ChipBatch[] = [];
  // A different terminal key or schedule source never reuses a kept answer.
  const chunks = Array.from({ length: Math.ceil(parts.length / 1000) }, (_, index) => {
    const chunk = parts.slice(index * 1000, (index + 1) * 1000);
    return { parts: chunk, key: JSON.stringify([getResolvedClientKey(), scheduleSource ?? null, chunk]) };
  });
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < chunks.length) {
      const index = next++;
      if (activeChipRequests === 2) await new Promise<void>(resolve => chipWaiters.push(resolve));
      else activeChipRequests++;
      try {
        const { parts: chunk, key } = chunks[index]!;
        const known = chipBatches.get(key);
        const send = async (version: string) => {
          const packed = await compressJsonBody({ parts: chunk, version });
          return failed ? undefined : request(packed);
        };
        let reply = await send(known?.version ?? '');
        // An omitted answer needs the kept copy of that exact version; otherwise ask once more for the full answer.
        if (reply && isUnchanged(reply) && known?.version !== reply.version) reply = await send('');
        if (!reply) continue;
        if (!isUnchanged(reply)) {
          batches[index] = reply;
          if (reply.version !== undefined) remember(chipBatches, key, reply, 32);
        } else if (known?.version === reply.version) {
          batches[index] = known;
          remember(chipBatches, key, known, 32);
        } else throw new Error('Invalid board response');
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        const waiter = chipWaiters.shift();
        if (waiter) waiter();
        else activeChipRequests--;
      }
    }
  };
  await Promise.all([worker(), worker()]);
  const versioned = batches.every(batch => batch.version !== undefined);
  const versions = batches.map(batch => batch.version).join(',');
  const resultKey = chunks.map(chunk => chunk.key).join('\n');
  const last = chipResults.get(resultKey);
  if (versioned && last?.versions === versions) {
    remember(chipResults, resultKey, last, CHIP_RESULT_LIMIT);
    return last.result;
  }
  const chipsByPartKey: GrindingPlanningBoardProcessChipsResponse['chipsByPartKey'] = {};
  for (const batch of batches) Object.assign(chipsByPartKey, batch.chipsByPartKey);
  const result = { chipsByPartKey };
  if (versioned) {
    remember(chipResults, resultKey, { versions, result }, CHIP_RESULT_LIMIT);
    const used = new Set([...chipResults.keys()].flatMap(key => key.split('\n')));
    for (const key of chipBatches.keys()) if (!used.has(key)) chipBatches.delete(key);
  }
  return result;
}

export async function getKioskGrindingPlanningBoardProcessChips(body: GrindingPlanningBoardProcessChipsRequest, scheduleSource?: GrindingPlanningBoardScheduleSource, signal?: AbortSignal) {
  const controller = signal && new AbortController();
  const abort = () => controller?.abort();
  signal?.throwIfAborted();
  signal?.addEventListener('abort', abort);
  return readPlanningBoardChipBatches(body.parts, scheduleSource, async ({ body: packed, headers }) => {
    controller?.signal.throwIfAborted();
    const { data } = await api.post<ChipReply>(
      '/kiosk/production-schedule/grinding-planning-board/process-chips',
      packed,
      ...(controller ? [{ signal: controller.signal, params: { scheduleSource }, ...(headers && { headers }) }]
        : scheduleSource == null && !headers ? [] : [{ params: { scheduleSource }, ...(headers && { headers }) }])
    );
    return data;
  }).catch(error => { abort(); throw error; }).finally(() => signal?.removeEventListener('abort', abort));
}

export type PlanningBoardPlant = ProductionSchedulePlant;

export type KioskGrindingPlanningBoardQuery = {
  plant?: PlanningBoardPlant;
  scheduleSource?: GrindingPlanningBoardScheduleSource;
  includePieces?: boolean;
  includeMountedSeibans?: boolean;
  dueSource?: 'excel' | 'scaw';
  category: GrindingPlanningBoardCategory;
  view: GrindingPlanningBoardView;
  fseibans?: readonly string[];
  boardVersions?: 1;
  cursor?: number;
  pageSize?: number;
  snapshotId?: string;
  completionFilter?: 'all' | 'complete' | 'incomplete';
};

function boardFilters(params: KioskGrindingPlanningBoardQuery) {
  return {
    ...(params.plant == null ? {} : { plant: params.plant }),
    ...(params.dueSource == null ? {} : { dueSource: params.dueSource }),
    ...(params.scheduleSource == null ? {} : { scheduleSource: params.scheduleSource }),
    category: params.category,
    view: params.view,
    includeLoad: false,
    ...(params.includePieces == null ? {} : { includePieces: params.includePieces }),
    ...(params.includeMountedSeibans ? { includeMountedSeibans: true } : {}),
    ...(params.fseibans && params.fseibans.length > 0 ? { fseibans: params.fseibans.join(',') } : {}),
    ...(params.completionFilter == null ? {} : { completionFilter: params.completionFilter })
  };
}

export async function getKioskGrindingPlanningBoardChanges(params: KioskGrindingPlanningBoardQuery, body: GrindingPlanningBoardChangesRequest, signal?: AbortSignal) {
  const { data } = await api.post<GrindingPlanningBoardChangesResponse>(
    '/kiosk/production-schedule/grinding-planning-board/changes', body, { params: boardFilters(params), signal }
  );
  return data;
}

export async function getKioskGrindingPlanningBoard(params: KioskGrindingPlanningBoardQuery) {
  const { data } = await api.get<GrindingPlanningBoardResponse>('/kiosk/production-schedule/grinding-planning-board', {
    params: {
      ...boardFilters(params),
      ...(params.boardVersions && { boardVersions: params.boardVersions }),
      ...(params.cursor == null ? {} : { cursor: params.cursor }),
      // Board-wide fields are read from the first page only.
      ...(params.cursor ? { boardFields: 'first' } : {}),
      ...(params.pageSize == null ? {} : { pageSize: params.pageSize }),
      ...(params.snapshotId == null ? {} : { snapshotId: params.snapshotId })
    }
  });
  return data;
}

export async function getKioskGrindingPlanningBoardLoad(category: GrindingPlanningBoardCategory, scheduleSource?: GrindingPlanningBoardScheduleSource, plant?: PlanningBoardPlant) {
  const { data } = await api.get<GrindingPlanningBoardLoadResponse>('/kiosk/production-schedule/grinding-planning-board/load', {
    params: { category, ...(plant == null ? {} : { plant }), ...(scheduleSource == null ? {} : { scheduleSource }) }
  });
  return data;
}

export async function getKioskGrindingPlanningBoardSnapshot(params: KioskGrindingPlanningBoardQuery) {
  const first = await getKioskGrindingPlanningBoard({ ...params, cursor: 0, pageSize: 160 });
  const items = [...first.items];
  const seenIds = new Set(first.items.map((item) => item.itemId));
  let nextCursor = first.nextCursor;
  let previousCursor = 0;
  while (nextCursor != null) {
    const cursor = Number(nextCursor);
    if (!Number.isInteger(cursor) || cursor <= previousCursor) {
      throw new Error('生産日程のページ情報が不正です。再読み込みしてください。');
    }
    const page = await getKioskGrindingPlanningBoard({ ...params, cursor, pageSize: GRINDING_PLANNING_BOARD_MAX_PAGE_SIZE, snapshotId: first.snapshotId });
    if (page.snapshotId !== first.snapshotId) {
      throw new Error('表示中の生産日程が更新されました。再読み込みしてください。');
    }
    for (const item of page.items) {
      if (seenIds.has(item.itemId)) throw new Error('生産日程のページに重複があります。再読み込みしてください。');
      seenIds.add(item.itemId);
      items.push(item);
    }
    previousCursor = cursor;
    nextCursor = page.nextCursor;
  }
  return { ...first, items, nextCursor: null };
}

export async function getKioskGrindingPlanningBoardSeibanCandidates(params: {
  plant?: PlanningBoardPlant;
  category: GrindingPlanningBoardCategory;
  completionFilter?: 'all' | 'incomplete';
}) {
  const { data } = await api.get<GrindingPlanningBoardSeibanCandidatesResponse>(
    '/kiosk/production-schedule/grinding-planning-board/seiban-candidates',
    { params }
  );
  return data;
}

export async function updateKioskGrindingPlanningBoardOverrides(payload: GrindingPlanningBoardOverridesRequest, operationId?: BoardRequestId): Promise<GrindingPlanningBoardOverridesResponse> {
  const { data } = await api.put<GrindingPlanningBoardOverridesResponse>(
    '/kiosk/production-schedule/grinding-planning-board/overrides',
    payload,
    ...(operationId === undefined ? [] : [boardHeaders(operationId)])
  );
  return data;
}

export async function updateKioskGrindingPlanningBoardMountTiming(payload: GrindingPlanningBoardMountTimingRequest, operationId?: BoardRequestId) {
  const { data } = await api.put<GrindingPlanningBoardMountTimingResponse>(
    '/kiosk/production-schedule/grinding-planning-board/mount-timing', payload,
    ...(operationId === undefined ? [] : [boardHeaders(operationId)])
  );
  return data;
}

export async function dismissKioskGrindingPlanningBoardMountBlinks(items: readonly (Pick<GrindingPlanningBoardItem, 'itemId' | 'sourceRowId'> & { expectedCreatedAt?: string })[]) {
  await api.post('/kiosk/production-schedule/grinding-planning-board/completion-blinks/dismiss', { items });
}

export async function updateKioskGrindingPlanningBoardPins(payload: GrindingPlanningBoardPinsRequest, operationId?: BoardRequestId): Promise<GrindingPlanningBoardOverridesResponse> {
  const { data } = await api.put<GrindingPlanningBoardOverridesResponse>(
    '/kiosk/production-schedule/grinding-planning-board/pins', payload,
    ...(operationId === undefined ? [] : [boardHeaders(operationId)])
  );
  return data;
}

export async function updateKioskGrindingPlanningBoardPlacements(payload: GrindingPlanningBoardPlacementsRequest, operationId?: BoardRequestId) {
  const { data } = await api.put<GrindingPlanningBoardOverridesResponse>(
    '/kiosk/production-schedule/grinding-planning-board/placements', payload,
    ...(operationId === undefined ? [] : [boardHeaders(operationId)])
  );
  return data;
}

export async function updateKioskGrindingPlanningBoardRank(payload: GrindingPlanningBoardRankRequest, operationId?: BoardRequestId) {
  const { data } = await api.put<GrindingPlanningBoardRankResponse>(
    '/kiosk/production-schedule/grinding-planning-board/rank',
    payload,
    ...(operationId === undefined ? [] : [boardHeaders(operationId)])
  );
  return data;
}

export async function updateKioskGrindingPlanningBoardResourceOrder(payload: GrindingPlanningBoardResourceOrderRequest, operationId?: BoardRequestId) {
  const { data } = await api.put<GrindingPlanningBoardResourceOrderResponse>(
    '/kiosk/production-schedule/grinding-planning-board/resource-order',
    payload,
    ...(operationId === undefined ? [] : [boardHeaders(operationId)])
  );
  return data;
}

/** A long lane lists every bar, which takes seconds on a slow uplink. */
async function packedOrder(payload: Parameters<typeof resourceOrderBody>[0], operationId?: BoardRequestId) {
  const { body, headers } = await compressJsonBody(resourceOrderBody(payload));
  const config = operationId === undefined ? undefined : boardHeaders(operationId);
  return [body, ...(config || headers ? [{ headers: { ...config?.headers, ...headers } }] : [])] as const;
}

export async function updateKioskGrindingPlanningBoardResourceMove(payload: GrindingPlanningBoardResourceMoveRequest, operationId?: BoardRequestId) {
  const { data } = await api.put<GrindingPlanningBoardResourceMoveResponse>(
    '/kiosk/production-schedule/grinding-planning-board/resource-move', ...await packedOrder(payload, operationId)
  );
  return data;
}

export async function updateKioskGrindingPlanningBoardResourceOrderBulk(payload: GrindingPlanningBoardResourceOrderBulkRequest, operationId?: BoardRequestId) {
  const { data } = await api.put<GrindingPlanningBoardResourceOrderResponse>(
    '/kiosk/production-schedule/grinding-planning-board/resource-order/bulk', ...await packedOrder(payload, operationId)
  );
  return data;
}

export async function updateKioskGrindingPlanningBoardSeibanOrder({
  addByDueDate, ...payload
}: GrindingPlanningBoardSeibanOrderRequest & { addByDueDate?: boolean }, operationId?: BoardRequestId) {
  const { data } = await api[addByDueDate ? 'post' : 'put']<GrindingPlanningBoardSeibanChecksResponse & { seibanOrder: string[] }>(
    '/kiosk/production-schedule/grinding-planning-board/seiban-order',
    payload,
    ...(operationId === undefined ? [] : [boardHeaders(operationId)])
  );
  return data;
}

export async function updateKioskGrindingPlanningBoardSeibanChecks(payload: GrindingPlanningBoardSeibanChecksRequest, operationId?: BoardRequestId) {
  const { data } = await api.put<GrindingPlanningBoardSeibanChecksResponse>(
    '/kiosk/production-schedule/grinding-planning-board/seiban-checks', payload,
    ...(operationId === undefined ? [] : [boardHeaders(operationId)])
  );
  return data;
}

export async function getKioskGrindingPlanningBoardDueDetail(fseiban: string, dueSource?: import('@raspi-system/shared-types').GrindingPlanningBoardDueScopeRequest['dueSource']) {
  const { data } = await api.get<GrindingPlanningBoardDueScopeSnapshot>(
    `/kiosk/production-schedule/grinding-planning-board/seiban/${encodeURIComponent(fseiban)}/due-detail`,
    dueSource ? { params: { dueSource } } : undefined
  );
  return data;
}

export async function updateKioskGrindingPlanningBoardDueScope(
  fseiban: string,
  payload: GrindingPlanningBoardDueScopeRequest
) {
  const { data } = await api.put<GrindingPlanningBoardDueScopeResponse>(
    `/kiosk/production-schedule/grinding-planning-board/seiban/${encodeURIComponent(fseiban)}/due-scope`,
    payload
  );
  return data;
}

export async function getKioskGrindingPlanningBoardResourceCapacity() {
  const { data } = await api.get<GrindingPlanningBoardResourceCapacityResponse>(
    '/kiosk/production-schedule/grinding-planning-board/resource-capacity'
  );
  return data;
}

export async function updateKioskGrindingPlanningBoardResourceCapacity(payload: GrindingPlanningBoardResourceCapacityRequest) {
  const { data } = await api.put<GrindingPlanningBoardResourceCapacityResponse>(
    '/kiosk/production-schedule/grinding-planning-board/resource-capacity', payload
  );
  return data;
}

export async function updateKioskGrindingPlanningBoardArrival(payload: GrindingPlanningBoardArrivalRequest & { recorded: boolean }, operationId?: BoardRequestId) {
  const { recorded, ...body } = payload;
  const url = '/kiosk/production-schedule/grinding-planning-board/arrival';
  const { data } = recorded ? await api.put<GrindingPlanningBoardArrivalResponse>(url, body,
    ...(operationId === undefined ? [] : [boardHeaders(operationId)]))
    : await api.delete<GrindingPlanningBoardArrivalResponse>(url, { data: body, ...(operationId ? boardHeaders(operationId) : {}) });
  return data;
}

export async function splitKioskSessakuPieces(payload: SessakuPiecesSplitRequest) {
  const { data } = await api.post<SessakuPiecesMutationResponse>('/kiosk/production-schedule/grinding-planning-board/pieces/split', payload);
  return data;
}
export async function mergeKioskSessakuPieces(payload: SessakuPiecesMergeRequest) {
  const { data } = await api.post<SessakuPiecesMutationResponse>('/kiosk/production-schedule/grinding-planning-board/pieces/merge', payload);
  return data;
}
export async function setKioskSessakuPieceCompletion(pieceId: string, payload: SessakuPieceCompletionRequest) {
  const { data } = await api.put<SessakuPiecesMutationResponse>(`/kiosk/production-schedule/grinding-planning-board/pieces/${encodeURIComponent(pieceId)}/completion`, payload);
  return data;
}

export async function updateKioskGrindingPlanningBoardFirstProcessArrival(payload: GrindingPlanningBoardFirstProcessArrivalRequest, operationId?: BoardRequestId) {
  const { data } = await api.put<GrindingPlanningBoardFirstProcessArrivalResponse>(
    '/kiosk/production-schedule/grinding-planning-board/first-process-arrival', payload,
    ...(operationId === undefined ? [] : [boardHeaders(operationId)]));
  return data;
}

export async function getKioskGrindingPlanningBoardResourceMinutes() {
  const { data } = await api.get<GrindingPlanningBoardResourceMinutesResponse>('/kiosk/production-schedule/grinding-planning-board/resource-minutes');
  return data;
}
export async function updateKioskGrindingPlanningBoardResourceMinutesSource(payload: GrindingPlanningBoardResourceMinutesSourceRequest) {
  const { data } = await api.put<GrindingPlanningBoardResourceMinutesResponse>('/kiosk/production-schedule/grinding-planning-board/resource-minutes/source', payload);
  return data;
}
export async function updateKioskGrindingPlanningBoardResourcePartMinutes(payload: GrindingPlanningBoardResourcePartMinutesRequest) {
  const { data } = await api.put<GrindingPlanningBoardResourceMinutesResponse>('/kiosk/production-schedule/grinding-planning-board/resource-minutes/value', payload);
  return data;
}

export async function autoUnitSplitKioskSessakuPieces() {
  const { data } = await api.post<SessakuPiecesAutoUnitSplitResponse>('/kiosk/production-schedule/grinding-planning-board/pieces/auto-unit-split', {});
  return data;
}

export async function setKioskSessakuPieceOpCompletion(pieceId: string, opNo: number, payload: SessakuPieceOpCompletionRequest) {
  const { data } = await api.put<SessakuPiecesMutationResponse>(`/kiosk/production-schedule/grinding-planning-board/pieces/${encodeURIComponent(pieceId)}/ops/${opNo}/completion`, payload);
  return data;
}

export async function getKioskGrindingPlanningBoardTestBarPartCandidates(resourceCd?: string) {
  const params = resourceCd === undefined ? { exactNames: true } : { resourceCd };
  return (await api.get<GrindingPlanningBoardTestBarPartCandidatesResponse>('/kiosk/production-schedule/grinding-planning-board/test-bars/part-candidates', { params })).data;
}

export type GrindingPlanningBoardPair = {
  id: string;
  firstPartCode: string;
  firstPartName: string;
  secondPartCode: string;
  secondPartName: string;
};
export type GrindingPlanningBoardPairPart = { partCode: string; partName: string };
type CountedPairPart = GrindingPlanningBoardPairPart & { seibanCount: number };
const pairsPath = '/kiosk/production-schedule/grinding-planning-board/pairs';

export async function getKioskGrindingPlanningBoardPairs() {
  return (await api.get<{ pairs: GrindingPlanningBoardPair[] }>(pairsPath)).data;
}

export async function getKioskGrindingPlanningBoardPairCandidates(plant?: PlanningBoardPlant) {
  return (await api.get<{ parts: GrindingPlanningBoardPairPart[] }>(`${pairsPath}/candidates`, { params: { plant } })).data;
}

export async function getKioskGrindingPlanningBoardPairStatus(plant?: PlanningBoardPlant) {
  return (await api.get<{ parts: CountedPairPart[] }>(`${pairsPath}/status`, { params: { plant } })).data;
}

export async function getKioskGrindingPlanningBoardPairSuggestions(partCode: string, plant?: PlanningBoardPlant) {
  return (await api.get<{ suggestions: CountedPairPart[] }>(`${pairsPath}/suggestions`, { params: { partCode, plant } })).data;
}

export async function createKioskGrindingPlanningBoardPair(pair: Omit<GrindingPlanningBoardPair, 'id'>) {
  return (await api.post<{ pair: GrindingPlanningBoardPair }>(pairsPath, pair)).data;
}

export async function deleteKioskGrindingPlanningBoardPair(id: string) {
  return (await api.delete<{ deleted: boolean }>(`${pairsPath}/${id}`)).data;
}

export async function createKioskGrindingPlanningBoardTestBar(body: GrindingPlanningBoardTestBarCreateRequest) {
  return (await api.post<GrindingPlanningBoardTestBarMutationResponse>('/kiosk/production-schedule/grinding-planning-board/test-bars', body)).data;
}
export async function mutateKioskGrindingPlanningBoardTestBar(id: string, action: GrindingPlanningBoardTestBarAction, body: GrindingPlanningBoardTestBarMutationRequest) {
  const path = `/kiosk/production-schedule/grinding-planning-board/test-bars/${id.replace(/^test:/, '')}`;
  if (action === 'delete') return (await api.delete<GrindingPlanningBoardTestBarMutationResponse>(path, { data: body })).data;
  if (action === 'restore') return (await api.post<GrindingPlanningBoardTestBarMutationResponse>(`${path}/restore`, body)).data;
  if (action === 'minutes') return (await api.put<GrindingPlanningBoardTestBarMutationResponse>(`${path}/minutes`, body)).data;
  if (action === 'rename') return (await api.put<GrindingPlanningBoardTestBarMutationResponse>(`${path}/name`, body)).data;
  if (action === 'mount' || action === 'unmount') return (await api.put<GrindingPlanningBoardTestBarMutationResponse>(`${path}/mount`, { ...body, intent: action })).data;
  return (await api.put<GrindingPlanningBoardTestBarMutationResponse>(`${path}/completion`, { ...body, intent: action })).data;
}

export async function splitKioskSessakuPieceOps(payload: SessakuPieceOpSplitRequest) {
  const { data } = await api.post<SessakuPiecesMutationResponse>('/kiosk/production-schedule/grinding-planning-board/pieces/ops/split', payload);
  return data;
}
export async function mergeKioskSessakuPieceOps(payload: SessakuPieceOpMergeRequest) {
  const { data } = await api.post<SessakuPiecesMutationResponse>('/kiosk/production-schedule/grinding-planning-board/pieces/ops/merge', payload);
  return data;
}

export async function configureKioskSessakuPieceOps(payload: SessakuPieceOpsConfigureRequest) {
  return (await api.post<SessakuPiecesMutationResponse>('/kiosk/production-schedule/grinding-planning-board/pieces/ops/configure', payload)).data;
}
export async function clearKioskSessakuPieceOps(payload: SessakuPieceOpsClearRequest) {
  return (await api.post<SessakuPiecesMutationResponse>('/kiosk/production-schedule/grinding-planning-board/pieces/ops/clear', payload)).data;
}

export async function getKioskSameModelResourceGroups() {
  const { data } = await api.get<import('@raspi-system/shared-types').ProductionScheduleSameModelResourceGroupsResponse>('/kiosk/production-schedule/grinding-planning-board/same-model-resource-groups');
  return data;
}
export async function replaceKioskSameModelResourceGroups(payload: import('@raspi-system/shared-types').KioskSameModelResourceGroupsRequest) {
  const { data } = await api.put<import('@raspi-system/shared-types').ProductionScheduleSameModelResourceGroupsResponse>('/kiosk/production-schedule/grinding-planning-board/same-model-resource-groups', payload);
  return data;
}
