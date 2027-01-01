/** 製番ボードの操作の組み合わせ試験の、端末側の部品(保存先の idb と通信)。 */
import { randomUUID } from 'node:crypto';

import { boardHeaders } from '@raspi-system/shared-types';
import type { Op, Refusal, Save } from './planning-board-operation-sequences.stale.js';
import type { FastifyInstance } from 'fastify';

const operationHeader = Object.keys(boardHeaders(randomUUID()).headers)[0]!.toLowerCase();
const stored = new Map<string, unknown>();
let page = 0; // 開き直しの後は、古いページの idb への書き込みを捨てる
let connection = 0; // 保存の接続が切れると増え、それより前に開いた接続は使えなくなる
export const nextPage = () => { page++; };
export const cutConnection = () => { connection++; };
const GONE = Symbol('gone');
export const openDB = async () => {
  const mine = page, opened = connection;
  return { close() {}, transaction() {
    if (opened !== connection) throw new DOMException('The database connection is closing.', 'InvalidStateError');
    const writes = new Map<string, unknown>();
    const read = (k: string) => writes.has(k) ? writes.get(k) : stored.has(k) ? stored.get(k) : GONE;
    let aborted = false;
    return { abort() { aborted = true; },
      get done() { return Promise.resolve().then(() => {
        if (aborted || mine !== page) return;
        for (const [k, v] of writes) v === GONE ? stored.delete(k) : stored.set(k, v);
      }); },
      store: {
        get: async (k: string) => { const v = read(k); return v === GONE ? undefined : structuredClone(v); },
        getKey: async (k: string) => read(k) === GONE ? undefined : k,
        getAllKeys: async () => [...new Set([...stored.keys(), ...writes.keys()])].filter(k => read(k) !== GONE),
        put: async (v: unknown, k: string) => { writes.set(k, structuredClone(v)); },
        delete: async (k: string) => { writes.set(k, GONE); }
      } };
  } };
};

type Sent = { method: string; url: string; headers: Record<string, string>; body: unknown };
export const net = { offline: false, loseNext: false, holdNext: false,
  held: null as null | ((deliver: boolean) => void), reached: null as null | (() => void) };
export const sent = new Map<string, Sent>();
export const rejected: string[] = []; // サーバーが断った保存(版の古さの断りを除く)

type Draft = Omit<Save, 'lost' | 'steps'> & { revisions: Record<string, string>; lanes: Record<string, string> };
const drafts = new Map<string, Draft>(); // 送った操作
const saves = new Map<string, Save>(); // 成功した保存(成功順)
const lostReplies = new Set<string>(); // 保存は通ったのに、応答を端末へ渡さなかった操作
export const refusals: Omit<Refusal, 'later'>[] = []; // 版の古さの断り
let sending = '';
let boardRequest: Sent; // 端末が最後に読んだ盤面の要求

/** payload の中の itemId を持つ物をすべて集める。 */
const references = (value: any): { itemId: string; itemRevision?: string }[] => !value || typeof value !== 'object' ? []
  : [...(typeof value.itemId === 'string' ? [value] : []), ...Object.values(value).flatMap(references)];

/** 送る操作と、その瞬間の送信待ちを覚える。 */
export function beginSend(op: any, type: string, queued: any[]) {
  const refs = references(op.payload);
  const byId = new Map<string, any>(queued.map(o => [o.operationId, o]));
  const waitsForLost = (ids: string[], seen = new Set<string>()): boolean => ids.some(id => {
    if (saves.has(id) && lostReplies.has(id)) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return waitsForLost(byId.get(id)?.dependencyIds ?? [], seen);
  });
  sending = op.operationId;
  drafts.set(sending, { operationId: sending, originalId: op.originalOperationId ?? sending, operationType: op.operationType, type, sequence: op.sequence,
    moved: [...new Set<string>([...op.targetIds, ...refs.map(ref => ref.itemId)])],
    anchors: op.operationType === 'placements' ? op.payload.placements.flatMap((p: any) => [p.after, p.before]).filter((id: unknown) => id != null) : [],
    revisions: Object.fromEntries(refs.flatMap(ref => ref.itemRevision ? [[ref.itemId, ref.itemRevision]] : [])),
    lanes: { ...op.payload.laneRevisions },
    waiting: queued.filter(o => o.sequence < op.sequence && o.firstSentAt == null)
      .map(o => ({ operationId: o.operationId, waitsForLost: waitsForLost(o.dependencyIds) })) });
}

const record = ({ revisions: _, lanes: __, ...draft }: Draft) => ({ ...draft, lost: lostReplies.has(draft.operationId) });

/** サーバーの今の盤面。端末が最後に読んだ時と同じ要求で読む。 */
const serverBoard = async (app: FastifyInstance) => (await app.inject({ method: 'GET', url: boardRequest.url, headers: boardRequest.headers })).json();

function recordSave(id: string, reply: any, lanes?: { before: Record<string, string>; after: Record<string, string> }) {
  if (saves.has(id)) return; // 2回目の成功(台帳からの返事)
  const draft = drafts.get(id)!;
  // 完了の返事は items を持たず、品と版を直下に持つ。
  const steps = Object.fromEntries([...(reply.items ?? []), reply].flatMap((item: any) => {
    const from = reply.previousItemRevisions?.[item.itemId] ?? draft.revisions[item.itemId];
    return item.itemRevision && from && from !== item.itemRevision ? [[item.itemId, { from, to: item.itemRevision }]] : [];
  }));
  for (const [lane, to] of Object.entries(lanes?.after ?? {})) {
    const from = lanes!.before[lane];
    if (from && from !== to) steps[lane] = { from, to };
  }
  saves.set(id, { ...record(draft), steps });
}

async function recordStale(app: FastifyInstance, kind: Refusal['kind']) {
  const draft = drafts.get(sending)!;
  const snapshot = [...saves.values()].map(save => ({ ...save, lost: lostReplies.has(save.operationId) }));
  const board = await serverBoard(app);
  const current = new Map<string, string>(kind === '列' ? Object.entries(board.laneRevisions) : board.items.map((i: any) => [i.itemId, i.itemRevision]));
  const { lost: _, ...op } = record(draft);
  refusals.push({ op, kind, saves: snapshot,
    refs: Object.entries(kind === '列' ? draft.lanes : draft.revisions).map(([itemId, revision]) => ({ itemId, revision, current: current.get(itemId) })) });
}

/** 1通りの最後に、断りの後の成り行きを埋める。 */
export function closeRefusals(refused: { operationId: string; originalOperationId?: string }[], decisions: any[]): Refusal[] {
  const gone = [...refused, ...decisions.filter(d => d.action === 'cancel' || d.action === 'unconfirmed')];
  return refusals.map(refusal => {
    const { operationId, originalId } = refusal.op;
    return { ...refusal, later: {
      succeeded: [...saves.values()].some(s => s.originalId === originalId && !refusal.saves.some(old => old.operationId === s.operationId)),
      refusedIds: new Set(refusals.filter(r => r.op.originalId === originalId).map(r => r.op.operationId)).size,
      dropped: gone.some(d => d.operationId === operationId || (d.originalOperationId ?? d.operationId) === originalId) } };
  });
}

/** 1通りごとの初期化。 */
export function resetDevice() {
  for (const collection of [stored, sent, drafts, saves, lostReplies]) collection.clear();
  rejected.length = refusals.length = 0;
  Object.assign(net, { offline: false, loseNext: false, holdNext: false, held: null });
}

const networkError = (config: unknown) => Object.assign(new Error('Network Error'), { config, isAxiosError: true, code: 'ERR_NETWORK' });

export function createAdapter(app: FastifyInstance, web: Record<string, any>, stats: { saves: number; legacyBulk: number }) {
  return async (config: any) => {
    if (net.offline) throw networkError(config);
    const full = new URL(web.api.getUri(config), 'http://x');
    const headers = { ...config.headers.toJSON(), 'x-client-key': 'A' } as Record<string, string>;
    let body: any = config.data;
    if (body instanceof Blob) body = Buffer.from(await body.arrayBuffer());
    else if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) body = Buffer.from(body as ArrayBuffer);
    const request = { method: config.method.toUpperCase(), url: full.pathname.replace(/^\/api/, '') + full.search, headers, body };
    const key = Object.keys(headers).find(name => name.toLowerCase() === operationHeader);
    const save = !!key && request.method !== 'GET';
    const lose = save && net.loseNext, hold = save && net.holdNext;
    if (lose) net.loseNext = false;
    if (hold) net.holdNext = false;
    // 列の版は品の返事に入らないので、応答を失うかもしれない保存の前後だけ盤面を読んで比べる。
    const before = lose || hold ? (await serverBoard(app)).laneRevisions : undefined;
    const res = await app.inject({ method: request.method as 'PUT', url: request.url, headers, payload: body });
    if (request.method === 'GET' && res.statusCode === 200 && request.url.includes('grinding-planning-board')) boardRequest = request;
    if (save) {
      stats.saves++;
      if (request.url.includes('resource-order/bulk')) stats.legacyBulk++;
      const stale = res.statusCode === 409 ? ({ STALE_PLANNING_BOARD_ITEM: '品', STALE_PLANNING_BOARD_LANE: '列' } as const)[res.json().errorCode as string] : undefined;
      if (res.statusCode < 300) {
        sent.set(headers[key!]!, request);
        recordSave(headers[key!]!, res.json(), before && { before, after: (await serverBoard(app)).laneRevisions });
      } else if (stale) await recordStale(app, stale);
      else rejected.push(`${request.url.split('/').pop()} ${res.statusCode} ${res.body.slice(0, 300)}`);
    }
    if (res.statusCode >= 500) console.log('5xx', request.method, request.url, res.body.slice(0, 500));
    const drop = () => {
      if (save && res.statusCode < 300) lostReplies.add(headers[key!]!);
      return networkError(config);
    };
    if (hold) {
      const deliver = await new Promise<boolean>(done => { net.held = done; net.reached?.(); });
      if (!deliver) throw drop();
    }
    if (lose) throw drop();
    const response = { data: res.body, status: res.statusCode, statusText: '', headers: res.headers, config, request: {} };
    if (res.statusCode >= 200 && res.statusCode < 300) return response;
    throw Object.assign(new Error('HTTP ' + res.statusCode + ' ' + res.body.slice(0, 300)), { response, config, isAxiosError: true });
  };
}
