/**
 * 組立の「操作の組み合わせ点検」(docs/guides/operation-sequence-check.md)。
 *
 * 2台のキオスクで、テンプレートの保存と改版と退役、ロット登録、社員タグでの開始と再開、締付の記録(手入力と
 * トルクレンチ)、次の工程、エリアやり直し、チェック項目、作業完了、作業アイテムの削除、記録の承認を
 * 好きな順に送る。各画面は開いた時点の中身を持ったまま古くなる。送る前に通信が切れる、返事だけ届かず
 * 押し直す、も混ぜる。期待値は試験内の模型で出し、1操作ごとに DB の行を項目ごとに突き合わせる。
 *
 * 画面にない送り方(混ぜていない):
 * - POST /assembly/work-sessions(ロットを通さない開始)と /cancel(取消)は、画面に呼び出し元がない。
 * - 従来方式のテンプレート(手入力の画面になる型)は、今の編集画面では作れない。既存データとして API で先に作る。
 * - 一覧は、並行して流れる他の試験を避けるため、画面にはない productNo の絞り込みを付けて取る。
 * - 手入力の1秒以内の連打の判定は時刻に左右されないよう、送る前に記録の時刻をずらす。
 *
 * まだ確かめていない範囲:
 * - 手順書の作成と編集、写真工程、動画、資料、打合せ、Hermes、要領書の閲覧順の API。
 * - トルクレンチの接続の予約と引き継ぎ、設定値を登録して照合する型式、機器の記憶の取り込み直し、
 *   管理者の例外入力、締付の訓練。
 * - チェックシート、製品構成と正式ID、到着状況、Excel 出力、製番の候補検索、管理画面。
 * - パスワードの入力違いは決まった手順の削除で1回だけ(回数の上限は他の試験と共有するため踏まない)。
 * - 同時に届く2つの要求、画面の描画そのもの(ボタンの出る条件は web の実装から写した)。
 *
 * 今の作りのまま合格にしている動き:
 * - 現物確認の方式の締付IDは、画面が前の版の値を送っても改版のたびに振り直される。
 * - チェックの確認日時は、印を外した時も書き換わる(本体は外す時は変えないつもりの書き方だが、列の自動更新で上書きされる。
 *   画面への返事は未チェックなら日時なし)。
 * - 上限超え NG の回数はやり直し後も引き継ぎ、次の1回でまた「やり直し」の知らせが出る。
 * - 現物確認は締付条件が同じ間、次の丸数字にも使える。進んだ後に古い丸数字あてのトルクが届くと「無視」の行が残る。
 * - 退役したテンプレートでも、登録済みのロットは開始できる。退役は退役済みにもう一度送っても成功する。
 * - 新規保存の返事が届かず押し直すと、次の版がもう1つでき、前の版は無効になる。
 */
import { randomUUID } from 'node:crypto';

import multipart from '@fastify/multipart';
import { buildAssemblyLotWorkIds } from '@raspi-system/shared-types';
import Fastify, { type FastifyInstance } from 'fastify';
import * as fc from 'fast-check';
import type { AsyncCommand } from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { computeAssemblyCheckSummary } from '../../services/assembly/assembly-check-summary.js';
import { toPrismaTorqueInputSource } from '../../services/assembly/assembly-torque-input.port.js';
import { isTorqueWithinLimits } from '../../services/torque-wrenches/torque-limit-judgement.policy.js';
import { recordRequiresAreaRestart } from '../../services/torque-wrenches/torque-upper-limit-ng.policy.js';
import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

const positive = (value: string | undefined, fallback: number) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
};
const SEED = positive(process.env.ASSEMBLY_SEQUENCE_SEED, 20270102);
const RUNS = positive(process.env.ASSEMBLY_SEQUENCE_RUNS, 150);
const TIME_LIMIT_MS = positive(process.env.ASSEMBLY_SEQUENCE_TIME_LIMIT_MS, 240_000);
const MAX_COMMANDS = 40;
const PREFIX = `ASQ${process.pid.toString(36)}X${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
const PASSWORD = '2520';
const LEGACY_WRENCH = 'CEM20N3X10D-BTLA';
const VALUES = [20, 20, 20, 15, 25, 25];
const LOWER = 18;
const UPPER = 22;

type Step = [kind: string, values: number[]];
const REPLAY: { id: string; steps: Step[] }[] | null = process.env.ASSEMBLY_SEQUENCE_REPLAY
  ? JSON.parse(process.env.ASSEMBLY_SEQUENCE_REPLAY)
  : null;
const emit = (result: object) => process.stdout.write(`\nOPSEQ_RESULT ${JSON.stringify(result)}\n`);
const describeFailure = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  const rule = message.match(/決まり[^[\s]*\[[^\]]+\]/)?.[0]
    ?? message.split('\n')[0]!.replace(/[0-9a-f-]{8,}|\d+/g, '#').slice(0, 120);
  return { rule, message: message.slice(0, 600) };
};
const isDefect = (error: unknown, steps: Step[]) => steps.length > 0 && (
  error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError
  || (error instanceof Error && error.message.includes('決まり'))
);
const stats = {
  runs: 0, saves: 0, commands: {} as Record<string, number>, refused: {} as Record<string, number>,
  known: {} as Record<string, number>
};
const count = (bucket: Record<string, number>, key: string) => { bucket[key] = (bucket[key] ?? 0) + 1; };

let db: typeof import('../../lib/prisma.js').prisma;
let app: FastifyInstance;
type Device = { id: string; apiKey: string; name: string };
const devices: Device[] = [];
type Person = { id: string; code: string; name: string; tag: string; active: boolean };
/** 社員2人と、無効な社員1人。4人目は登録のないタグ。 */
const people: Person[] = [];
let documentId = '';
let wrench: { modelId: string; groupId: string; profileId: string; serial: string };

type Mode = 'LEGACY' | 'REQUIRED';
type Spec = { markerNo: number; tighteningId: string | null }[][];
type Bolt = { id: string; markerNo: number; tighteningId: string };
type Template = {
  id: string; name: string; version: number; active: boolean; mode: Mode;
  areas: { id: string; bolts: Bolt[] }[]; check: { id: string; required: boolean } | null;
};
type Lot = { id: string; productNo: string; template: Template; device: Device; qty: number; wrenchId: string };
type Unit = { id: string; serialId: string; workId: string; lot: Lot; sort: number; gone: boolean; session: Session | null };
type TorqueRow = { seq: number; boltId: string; judgement: 'OK' | 'NG' | 'IGNORED'; value: number; row: Record<string, unknown> };
type Access = { type: 'START' | 'RESUME'; requestId: string; person: Person; device: Device };
type Session = {
  id: string; unit: Unit; status: 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED'; person: Person; device: Device;
  area: number; bolt: string | null; cancelReason: string | null;
  records: TorqueRow[]; accesses: Access[]; restarts: { seq: number; area: number }[];
  check: { checked: boolean; operator: string; at: string } | null;
  approval: { person: Person; device: Device } | null;
  confirmations: { id: string; boltId: string; device: Device; person: Person; fingerprint: string }[];
  events: { key: string; device: Device }[];
};
type Deletion = { unit: Unit; requestId: string; state: string; reason: string; device: Device };

type WorkScreen = {
  session: Session; authorized: boolean; status: string; area: number; bolt: string | null; records: number;
  latest: Map<string, string>; checked: boolean; confirmation: { id: string; boltId: string } | null;
};
type Screens = {
  editor: { source: Template | null; readOnly: boolean; spec: Spec; check: { required: boolean } | null } | null;
  home: { templates: Template[]; units: { unit: Unit; state: string }[] } | null;
  work: WorkScreen | null;
  approval: { token: string; session: Session; approved: boolean } | null;
};

class World {
  readonly code: string;
  templates: Template[] = [];
  lots: Lot[] = [];
  units: Unit[] = [];
  deletions: Deletion[] = [];
  screens: Screens[] = [0, 1].map(() => ({ editor: null, home: null, work: null, approval: null }));
  lastAgent: { device: Device; session: Session; payload: Record<string, unknown> } | null = null;
  seq = 0;
  constructor(run: number) { this.code = `${PREFIX}R${run}`; }
  get sessions() { return this.units.flatMap((u) => (u.session ? [u.session] : [])); }
}

const pick = <T>(list: T[], n: number): T | undefined => (list.length ? list[n % list.length] : undefined);
const bolts = (t: Template) => t.areas.flatMap((a) => a.bolts);
/** 進行中の作業では、エリアやり直しより前の記録は締付済みに数えない。 */
const superseded = (s: Session, r: TorqueRow) => s.status !== 'COMPLETED'
  && s.restarts.some((x) => x.seq > r.seq && s.unit.lot.template.areas[x.area]!.bolts.some((b) => b.id === r.boltId));
const counted = (s: Session) => s.records.filter((r) => !superseded(s, r));
const okBolts = (s: Session) => new Set(counted(s).filter((r) => r.judgement === 'OK').map((r) => r.boltId));
const latestStatus = (s: Session) =>
  new Map(counted(s).filter((r) => r.judgement !== 'IGNORED').map((r) => [r.boltId, r.judgement === 'OK' ? 'ok' : 'ng']));
const checksDone = (s: Session) => {
  const item = s.unit.lot.template.check;
  return computeAssemblyCheckSummary(
    item ? [item] : [], item && s.check ? [{ checkItemId: item.id, checked: s.check.checked }] : []
  ).allRequiredCompleted;
};
const unitState = (u: Unit) => !u.session ? 'before' : u.session.status === 'IN_PROGRESS' ? 'wip'
  : u.session.approval ? 'done' : 'pending';
const needsAreaRestart = (s: Session, index: number) => {
  const records = s.records.map((r) => ({ ...r.row, id: String(r.seq) })) as unknown as Parameters<typeof recordRequiresAreaRestart>[0];
  const record = records[index] as Parameters<typeof recordRequiresAreaRestart>[1];
  return recordRequiresAreaRestart(records, record, { upperLimit: UPPER, unit: 'N·m' });
};

async function call(method: 'GET' | 'POST' | 'DELETE', url: string, device: Device, payload?: object) {
  const res = await app.inject({
    method, url: `/api${url}`, headers: { 'x-client-key': device.apiKey }, ...(payload ? { payload } : {})
  });
  const json = res.body ? res.json() : {};
  expect(res.statusCode, `決まりZ[サーバーの失敗を返さない] ${method} ${url} ${res.body.slice(0, 300)}`).toBeLessThan(500);
  return { status: res.statusCode, json };
}

type Refusal = [status: number, message: string];
/**
 * 1回の送信。loss: 0 は届く前に切れる(何も起きない)、1 は返事だけ失う(模型は進むが画面は古いまま)。
 * 返すのは、画面に届いた成功の返事だけ。
 */
async function send(world: World, request: {
  method: 'POST' | 'DELETE'; url: string; device: Device; payload?: object; loss: number;
  refusal: Refusal | null; ok?: number; apply?: (json: any) => void | Promise<void>; onRefused?: () => void;
}): Promise<{ out: string; json: any }> {
  if (request.loss % 10 === 0) return { out: 'x', json: null };
  const { status, json } = await call(request.method, request.url, request.device, request.payload);
  const got = status < 400 ? [status] : [status, json.message];
  expect(got, `決まりR[断る理由がある時だけ、その理由で断る] ${request.method} ${request.url} ${JSON.stringify(json).slice(0, 300)}`)
    .toEqual(request.refusal ?? [request.ok ?? 200]);
  const seen = request.loss % 10 !== 1;
  if (request.refusal) {
    count(stats.refused, String(status));
    if (seen) request.onRefused?.();
    return { out: '-', json: null };
  }
  stats.saves += 1;
  await request.apply?.(json);
  return { out: 'o', json: seen ? json : null };
}

async function get(url: string, device: Device) {
  const { status, json } = await call('GET', url, device);
  expect(status, `決まりV[画面の読み込みは成功する] ${url}`).toBe(200);
  return json;
}

const workScreen = (s: Session, authorized: boolean, previous: WorkScreen | null = null): WorkScreen => ({
  session: s, authorized, status: s.status, area: s.area, bolt: s.bolt, records: s.records.length,
  latest: latestStatus(s), checked: Boolean(s.check?.checked),
  confirmation: previous?.session === s ? previous.confirmation : null
});

/** 画面に返る作業内容が模型どおりか。 */
function expectSessionShape(dto: any, s: Session) {
  expect({
    status: dto.status, area: dto.currentAreaId, bolt: dto.currentBoltId, operator: dto.operatorNameSnapshot,
    records: dto.torqueRecords.map((r: any) => [r.templateBoltId, r.judgement, r.accepted, r.value === null ? null : Number(r.value), r.requiresAreaRestart, r.supersededByAreaRestart]),
    areaOk: dto.areaTorqueSummaries.map((a: any) => a.acceptedOkCount),
    restarts: dto.restartLogs.length, approved: dto.approval !== null,
    checks: dto.checkItems.map((c: any) => Boolean(c.record?.checked))
  }, '決まりV[返る作業内容は受け付けた通り]').toEqual({
    status: s.status.toLowerCase(),
    area: s.area < 0 ? null : s.unit.lot.template.areas[s.area]!.id, bolt: s.bolt, operator: s.person.name,
    records: s.records.map((r, i) => [r.boltId, r.judgement.toLowerCase(), r.judgement === 'OK', r.value, needsAreaRestart(s, i), superseded(s, r)]),
    areaOk: s.unit.lot.template.areas.map((a) => counted(s).filter((r) => r.judgement === 'OK' && a.bolts.some((b) => b.id === r.boltId)).length),
    restarts: s.restarts.length, approved: s.approval !== null,
    checks: s.unit.lot.template.check ? [Boolean(s.check?.checked)] : []
  });
}

function addRecord(world: World, s: Session, input: {
  boltId: string; judgement: TorqueRow['judgement']; value: number; row: Record<string, unknown>;
}) {
  const attempt = s.records.filter((r) => r.boltId === input.boltId).length + 1;
  s.records.push({
    seq: ++world.seq, boltId: input.boltId, judgement: input.judgement, value: input.value,
    row: {
      sessionId: s.id, templateBoltId: input.boltId, attempt, value: input.value, judgement: input.judgement,
      accepted: input.judgement === 'OK', ignoredReason: null, inputUnit: 'N·m', valueNm: input.value,
      torqueWrenchProfileId: null, confirmationId: null, settingHistoryId: null, settingVerificationMode: null,
      serialNumberSnapshot: null, manufacturerSnapshot: null, modelNumberSnapshot: null,
      settingLowerLimitSnapshot: null, settingNominalTorqueSnapshot: null, settingUpperLimitSnapshot: null,
      settingUnitSnapshot: null, sourceClientDeviceId: null, sourceEventKey: null, expectedTemplateBoltId: null,
      deviceRecordedAt: null, deviceMemoryCounter: null, deviceJudgement: null, overrideActorUserId: null,
      overrideActorUsername: null, overrideReason: null, connectionLeaseId: null, connectionLeaseGeneration: null,
      recordedAt: 'set', ...input.row
    }
  });
}

/** OK なら同じエリアの次の丸数字へ進む。 */
function advanceBolt(s: Session) {
  const area = s.unit.lot.template.areas.find((a) => a.bolts.some((b) => b.id === s.bolt))!;
  s.bolt = area.bolts[area.bolts.findIndex((b) => b.id === s.bolt) + 1]?.id ?? null;
}

// ---- テンプレート ----

const newSpec = (n: number): Spec => {
  const shape = [[2], [1, 1], [1], [2, 1]][n % 4]!;
  let markerNo = 0;
  return shape.map((size) => Array.from({ length: size }, () => ({ markerNo: ++markerNo, tighteningId: null })));
};

function templatePayload(world: World, name: string, spec: Spec, check: { required: boolean } | null, mode: Mode) {
  const page = { assemblyProcedureDocumentId: documentId, kioskDocumentId: null, pageIndex: 0 };
  return {
    name, modelCode: world.code, procedurePattern: 'P1', procedureDocumentId: documentId,
    areas: spec.map((area, i) => ({
      sortOrder: i, processNo: `${i + 1}0`, areaCode: `A${i + 1}`, areaName: `エリア${i + 1}`, unitCode: 'U1',
      requireManualAdvance: true,
      bolts: area.map((bolt, j) => ({
        sortOrder: j, ...(bolt.tighteningId ? { tighteningId: bolt.tighteningId } : {}), markerNo: bolt.markerNo,
        xRatio: bolt.markerNo / 10, yRatio: 0.5, calloutTipXRatio: null, calloutTipYRatio: null, boltSpec: 'M10x35',
        ...(mode === 'REQUIRED'
          ? { nominalDiameter: 'M10', boltLengthMm: 35, material: 'SCM435', strengthClass: '10.9', capabilityGroupId: wrench.groupId }
          : {}),
        nominalTorque: 20, lowerLimit: LOWER, upperLimit: UPPER, unit: 'N·m', ...page
      }))
    })),
    checkItems: check ? [{ markerNo: 1, label: '確認', required: check.required, xRatio: 0.2, yRatio: 0.2, calloutTipXRatio: null, calloutTipYRatio: null, sortOrder: 0, ...page }] : [],
    traceabilityMode: mode,
    ...(mode === 'REQUIRED' ? {
      procedureItems: [{ assemblyProcedureDocumentId: documentId, kioskDocumentId: null, label: null }],
      procedureSteps: [{ ...page, viewMode: 'full_page', cropXRatio: null, cropYRatio: null, cropWidthRatio: null, cropHeightRatio: null, title: null, instructionText: null, emphasis: 'normal' }]
    } : {}),
    accessPassword: PASSWORD
  };
}

function addTemplate(world: World, dto: any, name: string, spec: Spec, check: { required: boolean } | null, mode: Mode) {
  const areas = dto.areas.map((a: any, i: number) => ({
    id: a.id,
    bolts: a.bolts.map((b: any, j: number) => {
      const want = spec[i]![j]!;
      // 現物確認の方式は、送った締付IDを使わず版ごとに振り直す。従来方式はここでは新規だけ。
      expect(b.tighteningId, '決まりD[受け付けた通りにだけ変わる] 締付ID').toMatch(new RegExp(`^TIGHTENING-${want.markerNo}-`));
      expect(b.tighteningId, '決まりD[受け付けた通りにだけ変わる] 締付IDは版ごと').not.toBe(want.tighteningId);
      return { id: b.id, markerNo: want.markerNo, tighteningId: b.tighteningId };
    })
  }));
  for (const t of world.templates) t.active = false;
  world.templates.push({
    id: dto.id, name, version: world.templates.length + 1, active: true, mode, areas,
    check: check ? { id: dto.checkItems[0].id, required: check.required } : null
  });
}

// ---- 操作 ----

/** v: [端末, 対象, 変種, 通信]。画面にその操作がなければ '.'。 */
const OPERATIONS: Record<string, (world: World, v: number[]) => Promise<string>> = {
  async legacyTemplate(world, v) {
    const spec = newSpec(v[1]!);
    const check = v[2]! % 2 ? { required: true } : null;
    const payload = templatePayload(world, 'L', spec, check, 'LEGACY');
    return (await send(world, {
      method: 'POST', url: '/assembly/templates', device: devices[v[0]! % 2]!, payload, loss: 5, refusal: null,
      apply: (json) => addTemplate(world, json.template, 'L', spec, check, 'LEGACY')
    })).out;
  },

  async editorOpen(world, v) {
    const screen = world.screens[v[0]! % 2]!;
    const source = v[2]! % 3 === 0 ? undefined : pick([...world.templates].reverse(), v[1]! % 3 === 0 ? v[1]! : 0);
    if (source) {
      const json = await get(`/assembly/templates/${source.id}`, devices[v[0]! % 2]!);
      expect([json.template.name, json.template.version, json.template.isActive], '決まりV[返るテンプレートは受け付けた通り]')
        .toEqual([source.name, source.version, source.active]);
    }
    screen.editor = {
      source: source ?? null, readOnly: source ? !source.active : false,
      spec: source ? source.areas.map((a) => a.bolts.map((b) => ({ markerNo: b.markerNo, tighteningId: b.tighteningId }))) : newSpec(v[1]!),
      check: source ? (source.check ? { required: source.check.required } : null) : [null, { required: true }, { required: false }][v[2]! % 3]!
    };
    return 'o';
  },

  async editorSave(world, v) {
    const device = devices[v[0]! % 2]!;
    const editor = world.screens[v[0]! % 2]!.editor;
    // 無効な版を開いた編集画面は読み取り専用。
    if (!editor || editor.readOnly) return '.';
    const { source } = editor;
    const spec = editor.spec.map((a) => a.map((b) => ({ ...b })));
    const last = spec.at(-1)!;
    if (v[2]! % 5 === 1) last.push({ markerNo: Math.max(...spec.flat().map((b) => b.markerNo)) + 1, tighteningId: null });
    if (v[2]! % 5 === 2 && last.length > 1) last.pop();
    const check = v[2]! % 5 === 3 ? (editor.check ? null : { required: true }) : editor.check;
    const name = `T${v[1]! % 7}`;
    const result = await send(world, {
      method: 'POST', url: source ? `/assembly/templates/${source.id}/revise` : '/assembly/templates', device,
      payload: templatePayload(world, name, spec, check, 'REQUIRED'), loss: v[3]!,
      refusal: source && !source.active ? [409, 'テンプレートは既に改版されています。最新の有効版を開き直してください'] : null,
      apply: (json) => addTemplate(world, json.template, name, spec, check, 'REQUIRED')
    });
    // 保存できたら編集画面を離れる。
    if (result.json) world.screens[v[0]! % 2]!.editor = null;
    return result.out;
  },

  async retire(world, v) {
    const home = world.screens[v[0]! % 2]!.home;
    const target = home && pick(home.templates, v[1]!);
    if (!target) return '.';
    return (await send(world, {
      method: 'DELETE', url: `/assembly/templates/${target.id}`, device: devices[v[0]! % 2]!,
      payload: { accessPassword: PASSWORD }, loss: v[3]!, refusal: null, ok: 204,
      apply: () => { target.active = false; }
    })).out;
  },

  async home(world, v) {
    const device = devices[v[0]! % 2]!;
    const list = await get('/assembly/templates?limit=200&q=' + encodeURIComponent(world.code), device);
    const templates = world.templates.filter((t) => t.active);
    expect(list.templates.filter((t: any) => t.modelCode === world.code).map((t: any) => t.id).sort(), '決まりV[一覧は受け付けた通り] テンプレート')
      .toEqual(templates.map((t) => t.id).sort());
    const units: { unit: Unit; state: string }[] = [];
    for (const lot of world.lots) {
      const alive = world.units.filter((u) => u.lot === lot && !u.gone);
      const lots = await get(`/assembly/lots/summary?limit=30&productNo=${lot.productNo}`, device);
      const serials = lots.lots.filter((l: any) => l.id === lot.id).flatMap((l: any) => l.serials);
      expect(serials.map((s: any) => [s.workId, s.status, s.workSessionId]), '決まりV[一覧は受け付けた通り] ロット')
        .toEqual(alive.map((u) => [u.workId, u.session?.status.toLowerCase() ?? 'not_started', u.session?.id ?? null]));
      for (const status of ['in_progress', 'completed'] as const) {
        const json = await get(`/assembly/work-sessions/summary?status=${status}&limit=30&productNo=${lot.productNo}`, device);
        const want = alive.flatMap((u) => (u.session?.status === status.toUpperCase() ? [u.session] : []));
        expect(json.sessions.filter((s: any) => s.productNo === lot.productNo).map((s: any) => [s.id, s.acceptedBoltCount, s.totalBoltCount, s.approval !== null]).sort(), `決まりV[一覧は受け付けた通り] ${status}`)
          .toEqual(want.map((s) => [s.id, okBolts(s).size, bolts(lot.template).length, s.approval !== null]).sort());
      }
      units.push(...alive.map((unit) => ({ unit, state: unitState(unit) })));
    }
    world.screens[v[0]! % 2]!.home = { templates: [...templates], units };
    return 'o';
  },

  async lot(world, v) {
    const device = devices[v[0]! % 2]!;
    const home = world.screens[v[0]! % 2]!.home;
    const template = home && pick(home.templates, v[1]!);
    if (!template) return '.';
    const qty = 1 + (v[2]! % 2);
    const duplicateProduct = v[2]! % 7 === 6 ? world.lots[0]?.productNo : undefined;
    const productNo = duplicateProduct ?? `${world.code}L${world.lots.length + 1}`;
    const auto = v[2]! % 3 === 0;
    const workIds = auto ? buildAssemblyLotWorkIds(productNo, qty) : Array.from({ length: qty }, (_, i) => `${productNo}-M${i + 1}`);
    const reused = !auto && v[2]! % 5 === 4 ? world.units[0]?.workId : undefined;
    if (reused) workIds[0] = reused;
    const taken = workIds.filter((id) => world.units.some((u) => u.workId === id));
    const wrenchId = template.mode === 'LEGACY' ? LEGACY_WRENCH : '';
    return (await send(world, {
      method: 'POST', url: '/assembly/lots', device, loss: v[3]!,
      payload: {
        templateId: template.id, productNo, expectedQuantity: qty, targetUnit: world.code,
        ...(wrenchId ? { torqueWrenchId: wrenchId } : {}), ...(auto ? { workIdMode: 'auto' } : { workIdMode: 'manual', workIds })
      },
      refusal: world.lots.some((l) => l.productNo === productNo) ? [409, `製番 ${productNo} のロットは既に登録されています`]
        : !template.active ? [404, '有効な組立テンプレートが見つかりません']
          : taken.length ? [409, `登録済みの作業用IDがあります: ${taken.join(', ')}`] : null,
      apply: (json) => {
        const lot: Lot = { id: json.lot.id, productNo, template, device, qty, wrenchId };
        world.lots.push(lot);
        json.lot.serials.forEach((serial: any, i: number) => world.units.push({
          id: serial.workUnitId, serialId: serial.id, workId: workIds[i]!, lot, sort: i, gone: false, session: null
        }));
      }
    })).out;
  },

  async start(world, v) {
    const device = devices[v[0]! % 2]!;
    const home = world.screens[v[0]! % 2]!.home;
    const unit = home && pick(home.units.filter((u) => u.state === 'before'), v[1]!)?.unit;
    if (!unit) return '.';
    const person = [people[0], people[0], people[0], people[1], people[2], undefined][v[2]! % 6];
    const requestId = randomUUID();
    const result = await send(world, {
      method: 'POST', url: `/assembly/lots/${unit.lot.id}/serials/${unit.serialId}/start`, device,
      payload: { operatorNfcTagUid: person?.tag ?? `${PREFIX}-UNKNOWN`, requestId }, loss: v[3]!,
      refusal: unit.gone ? [409, '削除済みの作業用IDは開始できません']
        : unit.session ? [409, 'この作業用IDは既に開始されています。再読込して仕掛中から再開してください。']
          : !person ? [404, '社員タグが見つかりません']
            : !person.active ? [403, '有効な社員のみ組立作業を開始・再開できます'] : null,
      apply: (json) => {
        unit.session = {
          id: json.session.id, unit, status: 'IN_PROGRESS', person: person!, device, area: 0,
          bolt: unit.lot.template.areas[0]!.bolts[0]!.id, cancelReason: null, records: [],
          accesses: [{ type: 'START', requestId, person: person!, device }], restarts: [], check: null,
          approval: null, confirmations: [], events: []
        };
        expectSessionShape(json.session, unit.session);
      }
    });
    if (result.json) world.screens[v[0]! % 2]!.work = workScreen(unit.session!, true);
    return result.out;
  },

  async open(world, v) {
    const home = world.screens[v[0]! % 2]!.home;
    const unit = home && pick(home.units.filter((u) => u.state !== 'before'), v[1]!)?.unit;
    if (!unit) return '.';
    const session = unit.session!;
    const json = await get(`/assembly/work-sessions/${session.id}`, devices[v[0]! % 2]!);
    expectSessionShape(json.session, session);
    world.screens[v[0]! % 2]!.work = workScreen(session, false);
    return 'o';
  },

  /** 進行中の作業を開いた画面で、社員タグをかざして再開する。 */
  async scan(world, v) {
    const device = devices[v[0]! % 2]!;
    const work = world.screens[v[0]! % 2]!.work;
    if (!work || work.authorized || work.status !== 'IN_PROGRESS') return '.';
    const s = work.session;
    const person = [people[0], people[1], people[0], people[1], people[2], undefined][v[2]! % 6];
    const requestId = randomUUID();
    const result = await send(world, {
      method: 'POST', url: `/assembly/work-sessions/${s.id}/operator-access`, device,
      payload: { operatorNfcTagUid: person?.tag ?? `${PREFIX}-UNKNOWN`, requestId }, loss: v[3]!,
      refusal: s.unit.gone ? [409, '削除済みの作業用IDは変更できません']
        : s.status !== 'IN_PROGRESS' ? [409, '進行中の作業だけ再開できます']
          : !person ? [404, '社員タグが見つかりません']
            : !person.active ? [403, '有効な社員のみ組立作業を開始・再開できます'] : null,
      apply: (json) => {
        s.person = person!;
        s.device = device;
        s.accesses.push({ type: 'RESUME', requestId, person: person!, device });
        expectSessionShape(json.session, s);
      }
    });
    if (result.json) world.screens[v[0]! % 2]!.work = workScreen(s, true);
    return result.out;
  },

  /** 手入力の「記録」(従来方式だけ)。 */
  async torque(world, v) {
    const device = devices[v[0]! % 2]!;
    const work = world.screens[v[0]! % 2]!.work;
    if (!work?.authorized || work.status !== 'IN_PROGRESS' || !work.bolt || work.session.unit.lot.template.mode !== 'LEGACY') return '.';
    const s = work.session;
    const value = VALUES[v[1]! % VALUES.length]!;
    const source = v[2]! % 4 === 1 ? 'mock' : 'manual';
    const quick = v[2]! % 5 === 2 && s.records.at(-1)?.judgement === 'OK';
    await db.$executeRaw`UPDATE "AssemblyTorqueRecord" SET "recordedAt" = "recordedAt" - interval '2 seconds' WHERE "sessionId" = ${s.id}`;
    if (quick) {
      const last = await db.assemblyTorqueRecord.findFirstOrThrow({ where: { sessionId: s.id }, orderBy: { createdAt: 'desc' } });
      await db.assemblyTorqueRecord.update({ where: { id: last.id }, data: { recordedAt: new Date() } });
    }
    const result = await send(world, {
      method: 'POST', url: `/assembly/work-sessions/${s.id}/record-torque`, device, loss: v[3]!,
      payload: { value, source, expectedBoltId: work.bolt, expectedRecordCount: work.records },
      refusal: s.unit.gone ? [409, '削除済みの作業用IDは変更できません']
        : s.device !== device ? [403, '作業端末が一致しません']
          : s.status !== 'IN_PROGRESS' ? [409, 'この作業は入力できない状態です']
            : work.bolt !== s.bolt || work.records !== s.records.length ? [409, '締付記録が更新されました。現在の締付箇所を確認してください。'] : null,
      // 断られたら画面は読み直す。
      onRefused: () => { world.screens[v[0]! % 2]!.work = workScreen(s, true, work); },
      apply: (json) => {
        const boltId = s.bolt!;
        const judgement = quick ? 'IGNORED' : isTorqueWithinLimits(value, LOWER, UPPER) ? 'OK' : 'NG';
        addRecord(world, s, {
          boltId, judgement, value,
          row: {
            inputSource: toPrismaTorqueInputSource(source), rawPayload: { source, value },
            ...(quick ? { ignoredReason: 'DUPLICATE_WITHIN_1S' } : {})
          }
        });
        if (judgement === 'OK') advanceBolt(s);
        expect([json.outcome.kind, json.outcome.requiresAreaRestart], '決まりV[返る判定]').toEqual([
          quick ? 'ignored_duplicate' : judgement === 'OK' ? 'accepted_ok' : 'recorded_ng',
          needsAreaRestart(s, s.records.length - 1)
        ]);
        expectSessionShape(json.session, s);
      }
    });
    if (result.json) world.screens[v[0]! % 2]!.work = workScreen(s, true, work);
    return result.out;
  },

  /** 現物の製造番号と設定を確認した。 */
  async confirm(world, v) {
    const device = devices[v[0]! % 2]!;
    const work = world.screens[v[0]! % 2]!.work;
    if (!work?.authorized || work.status !== 'IN_PROGRESS' || !work.bolt || work.session.unit.lot.template.mode !== 'REQUIRED') return '.';
    const s = work.session;
    const boltId = work.bolt;
    let id = '';
    const result = await send(world, {
      method: 'POST', url: `/assembly/work-sessions/${s.id}/torque-wrench-confirmations`, device, loss: v[3]!, ok: 201,
      payload: { expectedTemplateBoltId: boltId, torqueWrenchProfileId: wrench.profileId, physicalDisplayConfirmed: true },
      refusal: s.device !== device ? [403, '作業端末が一致しません']
        : s.unit.gone ? [409, '削除済みの作業用IDは変更できません']
          : !s.bolt ? [409, '現在の締付箇所がありません']
            : s.bolt !== boltId ? [409, '表示中の丸数字が更新されています'] : null,
      apply: async (json) => {
        id = json.confirmation.id;
        const row = await db.assemblyTorqueWrenchConfirmation.findUniqueOrThrow({ where: { id } });
        expect(row.conditionFingerprint, '決まりD[受け付けた通りにだけ変わる] 条件の控え').not.toBe('');
        s.confirmations.push({ id, boltId, device, person: s.person, fingerprint: row.conditionFingerprint });
      }
    });
    if (result.json) work.confirmation = { id, boltId };
    return result.out;
  },

  /** 確認済みの画面でレンチを締める。届く丸数字は画面に出ている物。 */
  async agent(world, v) {
    const device = devices[v[0]! % 2]!;
    const work = world.screens[v[0]! % 2]!.work;
    if (!work?.authorized || work.status !== 'IN_PROGRESS' || !work.bolt || !work.confirmation) return '.';
    const s = work.session;
    const value = VALUES[v[1]! % VALUES.length]!;
    const key = `${PREFIX}-E${randomUUID()}`;
    const expected = work.bolt;
    const confirmationId = work.confirmation.id;
    const payload = {
      sourceEventKey: key, expectedTemplateBoltId: expected, confirmationId, serialNumber: wrench.serial,
      value, unit: 'N·m', rawPayload: { raw: key }
    };
    world.lastAgent = { device, session: s, payload };
    const result = await send(world, {
      method: 'POST', url: `/assembly/work-sessions/${s.id}/record-torque`, device, payload, loss: v[3]!,
      refusal: s.device !== device ? [403, '作業端末が一致しません']
        : s.status !== 'IN_PROGRESS' ? [409, 'この作業は入力できない状態です']
          : s.unit.gone ? [409, '削除済みの作業用IDは入力できません']
            : !s.bolt ? [409, '現在の締付箇所がありません'] : null,
      apply: (json) => {
        const stale = s.bolt !== expected;
        const judgement = stale ? 'IGNORED' : isTorqueWithinLimits(value, LOWER, UPPER) ? 'OK' : 'NG';
        const common = {
          inputSource: 'AGENT', rawPayload: { raw: key }, serialNumberSnapshot: wrench.serial,
          sourceClientDeviceId: device.id, sourceEventKey: key, expectedTemplateBoltId: expected
        };
        addRecord(world, s, {
          boltId: s.bolt!, judgement, value,
          row: stale
            ? { ...common, ignoredReason: 'STALE_TEMPLATE_BOLT', valueNm: null }
            : {
                ...common, torqueWrenchProfileId: wrench.profileId, confirmationId,
                settingVerificationMode: 'BOLT_CONDITION_ONLY', manufacturerSnapshot: 'TOHNICHI', modelNumberSnapshot: `${PREFIX}-W`
              }
        });
        s.events.push({ key, device });
        if (judgement === 'OK') advanceBolt(s);
        expect([json.outcome.kind, json.outcome.requiresAreaRestart], '決まりV[返る判定]').toEqual([
          stale ? 'rejected' : judgement === 'OK' ? 'accepted_ok' : 'recorded_ng', needsAreaRestart(s, s.records.length - 1)
        ]);
      }
    });
    // 画面は記録の到着を読み直して追いかける。
    if (result.json) world.screens[v[0]! % 2]!.work = workScreen(s, true, work);
    return result.out;
  },

  /** 端末の中継が、同じ締付をもう一度送る。 */
  async resend(world, v) {
    const last = world.lastAgent;
    if (!last) return '.';
    const { session: s, device, payload } = last;
    // 初回が届いていなければ、初回と同じ判定になるため対象外。
    if (!s.events.some((e) => e.key === payload.sourceEventKey)) return '.';
    const before = s.records.length;
    const result = await send(world, {
      method: 'POST', url: `/assembly/work-sessions/${s.id}/record-torque`, device, payload, loss: v[3]!, refusal: null
    });
    expect(s.records.length).toBe(before);
    return result.out;
  },

  async advance(world, v) {
    const device = devices[v[0]! % 2]!;
    const work = world.screens[v[0]! % 2]!.work;
    const allOk = (w: WorkScreen) => bolts(w.session.unit.lot.template).every((b) => w.latest.get(b.id) === 'ok');
    if (!work?.authorized || work.status !== 'IN_PROGRESS' || work.bolt || allOk(work)) return '.';
    const s = work.session;
    const areas = s.unit.lot.template.areas;
    const result = await send(world, {
      method: 'POST', url: `/assembly/work-sessions/${s.id}/advance-area`, device, loss: v[3]!,
      refusal: s.unit.gone ? [409, '削除済みの作業用IDは変更できません']
        : s.device !== device ? [403, '作業端末が一致しません']
          : s.status !== 'IN_PROGRESS' ? [409, 'この作業は進行中ではありません']
            : s.area < 0 ? [409, '次の工程はありません。作業完了してください。']
              : s.bolt ? [409, '現在のエリアに未完了の締付箇所があります'] : null,
      apply: (json) => {
        s.area = areas[s.area + 1] ? s.area + 1 : -1;
        s.bolt = s.area < 0 ? null : areas[s.area]!.bolts[0]!.id;
        expectSessionShape(json.session, s);
      }
    });
    if (result.json) world.screens[v[0]! % 2]!.work = workScreen(s, true, work);
    return result.out;
  },

  async restart(world, v) {
    const device = devices[v[0]! % 2]!;
    const work = world.screens[v[0]! % 2]!.work;
    if (!work?.authorized || work.status !== 'IN_PROGRESS' || work.area < 0) return '.';
    const s = work.session;
    const result = await send(world, {
      method: 'POST', url: `/assembly/work-sessions/${s.id}/restart-area`, device, loss: v[3]!,
      payload: { reason: '画面操作によるエリアやり直し' },
      refusal: s.unit.gone ? [409, '削除済みの作業用IDは変更できません']
        : s.device !== device ? [403, '作業端末が一致しません']
          : s.status !== 'IN_PROGRESS' ? [409, 'この作業は進行中ではありません']
            : s.area < 0 ? [400, 'やり直すエリアがありません'] : null,
      apply: (json) => {
        s.restarts.push({ seq: ++world.seq, area: s.area });
        s.bolt = s.unit.lot.template.areas[s.area]!.bolts[0]!.id;
        expectSessionShape(json.session, s);
      }
    });
    if (result.json) world.screens[v[0]! % 2]!.work = workScreen(s, true, work);
    return result.out;
  },

  async check(world, v) {
    const device = devices[v[0]! % 2]!;
    const work = world.screens[v[0]! % 2]!.work;
    const item = work?.session.unit.lot.template.check;
    if (!work?.authorized || work.status !== 'IN_PROGRESS' || !item) return '.';
    const s = work.session;
    const checked = !work.checked;
    const result = await send(world, {
      method: 'POST', url: `/assembly/work-sessions/${s.id}/record-check`, device, loss: v[3]!,
      payload: { checkItemId: item.id, checked },
      refusal: s.unit.gone ? [409, '削除済みの作業用IDは変更できません']
        : s.device !== device ? [403, '作業端末が一致しません']
          : s.status !== 'IN_PROGRESS' ? [409, 'この作業は入力できない状態です'] : null,
      apply: async () => {
        const row = await db.assemblyCheckRecord.findFirstOrThrow({ where: { sessionId: s.id } });
        // 確認日時は、印を外した時も含めて書き換わる(列の自動更新)。
        const at = row.checkedAt.toISOString();
        if (s.check) expect(at > s.check.at, '決まりD[受け付けた通りにだけ変わる] 確認日時は進む').toBe(true);
        s.check = { checked, operator: s.person.name, at };
      }
    });
    if (result.json) work.checked = checked;
    return result.out;
  },

  async complete(world, v) {
    const device = devices[v[0]! % 2]!;
    const work = world.screens[v[0]! % 2]!.work;
    if (!work?.authorized || work.status !== 'IN_PROGRESS') return '.';
    const s = work.session;
    const template = s.unit.lot.template;
    const required = template.check?.required;
    if (!bolts(template).every((b) => work.latest.get(b.id) === 'ok') || (required && !work.checked)) return '.';
    const refusal: Refusal | null = s.unit.gone ? [409, '削除済みの作業用IDは変更できません']
      : s.device !== device ? [403, '作業端末が一致しません']
        : s.status !== 'IN_PROGRESS' ? [409, 'この作業は進行中ではありません']
          : okBolts(s).size < bolts(template).length ? [409, '未完了の締付箇所があります']
            : !checksDone(s) ? [409, '必須チェック項目が未完了です'] : null;
    const result = await send(world, {
      method: 'POST', url: `/assembly/work-sessions/${s.id}/complete`, device, loss: v[3]!, refusal,
      apply: (json) => {
        s.status = 'COMPLETED';
        s.area = -1;
        s.bolt = null;
        expectSessionShape(json.session, s);
      }
    });
    if (result.json) world.screens[v[0]! % 2]!.work = workScreen(s, true, work);
    return result.out;
  },

  /** 一覧から作業アイテムを削除する。 */
  async remove(world, v) {
    const device = devices[v[0]! % 2]!;
    const home = world.screens[v[0]! % 2]!.home;
    const unit = home && pick(home.units, v[1]!)?.unit;
    if (!unit) return '.';
    const wrong = v[2] === 99;
    const requestId = randomUUID();
    const reason = `誤登録${v[2]! % 3}`;
    return (await send(world, {
      method: 'POST', url: `/assembly/work-units/${unit.id}/invalidate`, device, loss: v[3]!,
      payload: { accessPassword: wrong ? `${PASSWORD}x` : PASSWORD, reason, requestId },
      refusal: wrong ? [403, '製品構成・正式IDの管理パスワードが違います']
        : unit.gone ? [409, 'この作業用IDは既に削除済みです'] : null,
      apply: () => {
        const s = unit.session;
        const state = !s ? 'NOT_STARTED' : s.status === 'IN_PROGRESS' ? 'IN_PROGRESS' : s.approval ? 'APPROVED' : 'COMPLETED';
        if (s?.status === 'IN_PROGRESS') {
          s.status = 'CANCELLED';
          s.cancelReason = reason;
        }
        unit.gone = true;
        world.deletions.push({ unit, requestId, state, reason, device });
      }
    })).out;
  },

  /** 記録確認の画面をパスワードで開き、完了した記録を1件選ぶ。 */
  async approvalOpen(world, v) {
    const device = devices[v[0]! % 2]!;
    const done = world.units.filter((u) => !u.gone && u.session?.status === 'COMPLETED');
    const session = pick(done, v[1]!)?.session;
    if (!session) return '.';
    const verified = await call('POST', '/kiosk/assembly/record-approvals/verify-access-password', device, { password: PASSWORD });
    expect([verified.status, verified.json.success], '決まりR[断る理由がある時だけ、その理由で断る] 管理パスワード').toEqual([200, true]);
    const json = await get(`/assembly/work-sessions/${session.id}`, device);
    expectSessionShape(json.session, session);
    world.screens[v[0]! % 2]!.approval = { token: verified.json.token, session, approved: session.approval !== null };
    return 'o';
  },

  async approve(world, v) {
    const device = devices[v[0]! % 2]!;
    const screen = world.screens[v[0]! % 2]!.approval;
    if (!screen || screen.approved) return '.';
    const s = screen.session;
    const person = [people[1], people[0], people[1], people[2], undefined][v[2]! % 5];
    const tag = person?.tag ?? `${PREFIX}-UNKNOWN`;
    const resolved = await call('POST', '/assembly/operators/resolve-nfc', device, { uid: tag });
    const resolveRefusal: Refusal | null = !person ? [404, '社員タグが見つかりません']
      : !person.active ? [403, '有効な社員のみ組立作業を開始・再開できます'] : null;
    expect(resolved.status < 400 ? [resolved.status] : [resolved.status, resolved.json.message], '決まりR[断る理由がある時だけ、その理由で断る] タグ')
      .toEqual(resolveRefusal ?? [200]);
    if (resolveRefusal) return '-';
    const result = await send(world, {
      method: 'POST', url: `/assembly/work-sessions/${s.id}/record-approval/approve`, device, loss: v[3]!,
      payload: { approverEmployeeTagUid: tag, accessToken: screen.token },
      refusal: s.unit.gone ? [409, '削除済みの作業用IDは変更できません']
        : s.approval ? [409, 'この組立記録は既に承認済みです']
          : s.accesses.some((a) => a.person === person) ? [403, '同じ人は承認できません'] : null,
      apply: (json) => {
        s.approval = { person: person!, device };
        expectSessionShape(json.session, s);
      }
    });
    if (result.json) screen.approved = true;
    return result.out;
  }
};

// ---- DB の突き合わせ ----

const plain = (value: unknown): unknown => {
  if (value instanceof Date) return 'set';
  if (value && typeof value === 'object' && 'toNumber' in value) return (value as { toNumber(): number }).toNumber();
  return value;
};
const strip = (row: object, ...keys: string[]) => Object.fromEntries(
  Object.entries(row).filter(([k]) => !['createdAt', 'updatedAt', ...keys].includes(k)).map(([k, v]) => [k, plain(v)])
);
const sortBy = <T>(list: T[], key: (item: T) => string) => [...list].sort((a, b) => key(a).localeCompare(key(b)));

async function compareDb(world: World) {
  const page = { assemblyProcedureDocumentId: documentId, kioskDocumentId: null };
  const templates = await db.assemblyTemplate.findMany({
    where: { modelCode: world.code }, orderBy: { version: 'asc' },
    include: {
      areas: { orderBy: { sortOrder: 'asc' }, include: { bolts: { orderBy: { sortOrder: 'asc' } } } },
      checkItems: true, procedureItems: true, procedureSteps: true
    }
  });
  const actualTemplates = templates.map(({ areas, checkItems, procedureItems, procedureSteps, ...t }) => ({
    ...strip(t),
    areas: areas.map(({ bolts: list, ...a }) => ({ ...strip(a), bolts: list.map((b) => strip(b)) })),
    checks: checkItems.map((c) => strip(c)),
    items: procedureItems.map((i) => strip(i, 'id')),
    steps: procedureSteps.map((s) => strip(s, 'id'))
  }));
  const wantTemplates = world.templates.map((t) => ({
    id: t.id, modelCode: world.code, procedurePattern: 'P1', name: t.name, version: t.version, isActive: t.active,
    procedureDocumentId: documentId, traceabilityMode: t.mode,
    areas: t.areas.map((a, i) => ({
      id: a.id, templateId: t.id, sortOrder: i, processNo: `${i + 1}0`, areaCode: `A${i + 1}`, areaName: `エリア${i + 1}`,
      unitCode: 'U1', requireManualAdvance: true,
      bolts: a.bolts.map((b, j) => ({
        id: b.id, areaId: a.id, templateId: t.id, sortOrder: j, tighteningId: b.tighteningId, markerNo: b.markerNo,
        xRatio: b.markerNo / 10, yRatio: 0.5, calloutTipXRatio: null, calloutTipYRatio: null, boltSpec: 'M10x35',
        ...(t.mode === 'REQUIRED'
          ? { nominalDiameter: 'M10', boltLengthMm: 35, material: 'SCM435', strengthClass: '10.9', capabilityGroupId: wrench.groupId }
          : { nominalDiameter: null, boltLengthMm: null, material: null, strengthClass: null, capabilityGroupId: null }),
        nominalTorque: 20, lowerLimit: LOWER, upperLimit: UPPER, unit: 'N·m', ...page, pageIndex: 0
      }))
    })),
    checks: t.check ? [{
      id: t.check.id, templateId: t.id, markerNo: 1, label: '確認', required: t.check.required, xRatio: 0.2, yRatio: 0.2,
      calloutTipXRatio: null, calloutTipYRatio: null, sortOrder: 0, ...page, pageIndex: 0
    }] : [],
    items: t.mode === 'REQUIRED' ? [{ templateId: t.id, ...page, sortOrder: 0, label: null }] : [],
    steps: t.mode === 'REQUIRED' ? [{
      templateId: t.id, ...page, sortOrder: 0, pageIndex: 0, viewMode: 'FULL_PAGE', cropXRatio: null, cropYRatio: null,
      cropWidthRatio: null, cropHeightRatio: null, title: null, instructionText: null, emphasis: 'NORMAL'
    }] : []
  }));
  expect(actualTemplates, '決まりD[受け付けた通りにだけ変わる] テンプレート').toEqual(wantTemplates);

  const byProduct = { productNo: { startsWith: world.code } };
  const lots = await db.assemblyLot.findMany({ where: byProduct });
  expect(sortBy(lots.map((l) => strip(l)), (l) => String(l.id)), '決まりD[受け付けた通りにだけ変わる] ロット').toEqual(sortBy(world.lots.map((l) => ({
    id: l.id, templateId: l.template.id, productNo: l.productNo, expectedQuantity: l.qty, operatorEmployeeId: null,
    operatorNameSnapshot: '', targetUnit: world.code, torqueWrenchId: l.wrenchId,
    clientDeviceId: l.device.id, clientDeviceNameSnapshot: l.device.name
  })), (l) => l.id));

  const units = await db.assemblyWorkUnit.findMany({
    where: { workId: { startsWith: world.code } }, include: { lotSerial: true, invalidation: true }
  });
  expect(sortBy(units, (u) => u.id).map(({ lotSerial, invalidation, ...u }) => ({
    unit: strip(u), serial: lotSerial && strip(lotSerial),
    deletion: invalidation && strip(invalidation, 'id')
  })), '決まりD[受け付けた通りにだけ変わる] 作業用IDと削除の控え').toEqual(sortBy(world.units, (u) => u.id).map((u) => {
    const deletion = world.deletions.find((d) => d.unit === u);
    return {
      unit: { id: u.id, workId: u.workId, invalidatedAt: u.gone ? 'set' : null },
      serial: { id: u.serialId, lotId: u.lot.id, workUnitId: u.id, sortOrder: u.sort },
      deletion: deletion ? {
        workUnitId: u.id, requestId: deletion.requestId, sourceState: deletion.state, productNoSnapshot: u.lot.productNo,
        workIdSnapshot: u.workId, lotIdSnapshot: u.lot.id, lotSerialIdSnapshot: u.serialId,
        workSessionIdSnapshot: u.session?.id ?? null, reason: deletion.reason, invalidatedByUsernameSnapshot: null,
        invalidatedByClientDeviceId: deletion.device.id, invalidatedByClientDeviceNameSnapshot: deletion.device.name,
        invalidatedAt: 'set'
      } : null
    };
  }));

  const sessions = await db.assemblyWorkSession.findMany({
    where: byProduct,
    include: {
      operatorAccesses: { orderBy: { createdAt: 'asc' } }, torqueRecords: { orderBy: { createdAt: 'asc' } },
      torqueWrenchConfirmations: { orderBy: { confirmedAt: 'asc' } }, checkRecords: true,
      restartLogs: { orderBy: { createdAt: 'asc' } }, approval: true
    }
  });
  expect(sessions.length, '決まりD[受け付けた通りにだけ変わる] 作業の数').toBe(world.sessions.length);
  const events = await db.assemblyTorqueAgentEvent.findMany({
    where: { sourceEventKey: { startsWith: PREFIX }, torqueRecord: { session: byProduct } }, include: { torqueRecord: true }
  });
  expect(sortBy(events, (e) => e.sourceEventKey).map((e) => [e.sourceEventKey, e.sourceClientDeviceId, e.torqueRecord.sourceEventKey]),
    '決まりD[受け付けた通りにだけ変わる] 機器の送信の控え')
    .toEqual(sortBy(world.sessions.flatMap((s) => s.events), (e) => e.key).map((e) => [e.key, e.device.id, e.key]));

  for (const s of world.sessions) {
    const found = sessions.find((row) => row.id === s.id);
    expect(found, '決まりD[受け付けた通りにだけ変わる] 作業が残る').toBeDefined();
    const { operatorAccesses, torqueRecords, torqueWrenchConfirmations, checkRecords, restartLogs, approval, ...row } = found!;
    const u = s.unit;
    expect(strip(row), '決まりD[受け付けた通りにだけ変わる] 作業').toEqual({
      id: s.id, templateId: u.lot.template.id, workUnitId: u.id, lotSerialId: u.serialId, status: s.status,
      productNo: u.lot.productNo, workId: u.workId, nameplateNo: u.workId, operatorEmployeeId: s.person.id,
      operatorNameSnapshot: s.person.name, targetUnit: world.code, torqueWrenchId: u.lot.wrenchId,
      clientDeviceId: s.device.id, clientDeviceNameSnapshot: s.device.name,
      currentAreaId: s.area < 0 ? null : u.lot.template.areas[s.area]!.id, currentBoltId: s.bolt, startedAt: 'set',
      completedAt: found!.completedAt === null || s.unit.session !== s ? null : 'set',
      cancelledAt: s.status === 'CANCELLED' ? 'set' : null, cancelReason: s.cancelReason
    });
    expect(found!.completedAt !== null, '決まりD[受け付けた通りにだけ変わる] 完了日時').toBe(s.status === 'COMPLETED');
    expect(operatorAccesses.map((a) => strip(a, 'id', 'accessedAt')), '決まりD[受け付けた通りにだけ変わる] 作業者の記録').toEqual(s.accesses.map((a) => ({
      sessionId: s.id, employeeId: a.person.id, accessType: a.type, requestId: a.requestId,
      employeeCodeSnapshot: a.person.code, employeeNameSnapshot: a.person.name, employeeNfcTagUidSnapshot: a.person.tag,
      clientDeviceId: a.device.id, clientDeviceNameSnapshot: a.device.name
    })));
    expect(torqueRecords.map((r) => strip(r, 'id')), '決まりD[受け付けた通りにだけ変わる] 締付の記録').toEqual(s.records.map((r) => r.row));
    expect(torqueWrenchConfirmations.map((c) => strip(c, 'confirmedAt')), '決まりD[受け付けた通りにだけ変わる] 現物確認').toEqual(s.confirmations.map((c) => ({
      id: c.id, sessionId: s.id, templateBoltId: c.boltId, torqueWrenchProfileId: wrench.profileId, settingHistoryId: null,
      settingVerificationMode: 'BOLT_CONDITION_ONLY', observedLeaseGeneration: 0, observedAdoptedConfirmationId: null,
      conditionFingerprint: c.fingerprint, operatorEmployeeId: c.person.id, operatorNameSnapshot: c.person.name,
      clientDeviceId: c.device.id, clientDeviceNameSnapshot: c.device.name
    })));
    expect(checkRecords.map((c) => [c.sessionId, c.checkItemId, c.checked, c.checkedByOperatorName, c.checkedAt.toISOString()]),
      '決まりD[受け付けた通りにだけ変わる] チェック')
      .toEqual(s.check ? [[s.id, u.lot.template.check!.id, s.check.checked, s.check.operator, s.check.at]] : []);
    expect(restartLogs.map((l) => strip(l, 'id')), '決まりD[受け付けた通りにだけ変わる] やり直しの記録').toEqual(s.restarts.map((r) => ({
      sessionId: s.id, areaId: u.lot.template.areas[r.area]!.id, reason: '画面操作によるエリアやり直し'
    })));
    expect(approval && strip(approval, 'id'), '決まりD[受け付けた通りにだけ変わる] 承認').toEqual(s.approval ? {
      sessionId: s.id, approvedAt: 'set', approverEmployeeId: s.approval.person.id,
      approverEmployeeCodeSnapshot: s.approval.person.code, approverEmployeeNameSnapshot: s.approval.person.name,
      approverNfcTagUidSnapshot: s.approval.person.tag, comment: null,
      clientDeviceId: s.approval.device.id, clientDeviceNameSnapshot: s.approval.device.name
    } : null);
  }
}

// ---- 手順 ----

const step = (kind: string, choice = 0, variant = 0, kiosk = 0, loss = 5): Step => [kind, [kiosk, choice, variant, loss]];
/** 従来方式: テンプレート(1エリア2箇所、必須チェックあり)、ロット、開始まで。 */
const legacyStarted = [step('legacyTemplate', 0, 1), step('home'), step('lot', 0, 1), step('home'), step('start')];
/** 現物確認の方式: 編集画面で保存(2エリア、チェックなし)、ロット、開始、確認まで。 */
const requiredStarted = [
  step('editorOpen', 1, 0), step('editorSave'), step('home'), step('lot', 0, 1), step('home'), step('start'), step('confirm')
];
const legacyCompleted = [...legacyStarted, step('torque'), step('torque'), step('check'), step('complete')];
const STAGES: Step[][] = [
  [step('legacyTemplate', 1, 0), step('home')],
  [...legacyStarted.slice(0, 4)],
  legacyStarted,
  requiredStarted,
  [...legacyCompleted, step('home')]
];

let runs = 0;
async function execute(world: World, [kind, v]: Step) {
  const out = await OPERATIONS[kind]!(world, v);
  if (out !== '.') {
    count(stats.commands, kind);
    await compareDb(world);
  }
  return out;
}
async function newWorld(steps: Step[]) {
  const world = new World(++runs);
  stats.runs += 1;
  for (const s of steps) await execute(world, s);
  return world;
}

const FIXED: [string, Step[], string][] = [
  ['従来方式を開始から承認まで。同じ人は承認できない', [
    ...legacyCompleted, step('approvalOpen'), step('approve', 0, 1), step('approve')
  ], 'oooooooooo-o'],
  ['エリアやり直しの後は、締め直すまで完了できない(返事が届かず古いままの画面から押しても断る)', [
    ...legacyStarted, step('torque'), step('torque'), step('check'), step('restart', 0, 0, 0, 1), step('complete'),
    step('home'), step('open'), step('scan'), step('torque'), step('complete'), step('torque'), step('complete')
  ], 'ooooooooo-oooo.oo'],
  ['上限超え3回の後に下限未満、1秒以内の連打', [
    ...legacyStarted, step('torque', 4), step('torque', 4), step('torque', 4), step('torque', 3), step('torque'), step('torque', 0, 2)
  ], 'ooooooooooo'],
  ['返事が届かない手入力の押し直しは受け付けない', [
    ...legacyStarted, step('torque', 0, 0, 0, 1), step('torque'), step('torque')
  ], 'oooooo-o'],
  ['別の端末で再開すると、元の端末の操作は断る', [
    ...legacyStarted, step('home', 0, 0, 1), step('open', 0, 0, 1), step('scan', 0, 1, 1), step('torque'), step('torque', 0, 0, 1)
  ], 'oooooooo-o'],
  ['レンチ: 返事が届かず古い丸数字あてに締めた分は残すだけ。再送は増えない', [
    step('editorOpen', 3, 0), ...requiredStarted.slice(1), step('agent', 0, 0, 0, 1), step('agent'), step('resend'), step('agent'), step('advance'), step('agent'), step('complete')
  ], 'oooooooooooooo'],
  ['改版、古い編集画面の保存、退役後のロット登録と開始', [
    step('editorOpen', 0, 0), step('editorSave'), step('home'), step('editorOpen', 0, 1, 0), step('editorOpen', 0, 1, 1),
    step('editorSave', 1, 1), step('editorSave', 2, 0, 1), step('lot'), step('home'), step('lot', 0, 1), step('home'),
    step('retire'), step('start')
  ], 'oo--ooooo'],
  ['進行中の削除と、削除後の古い画面', [
    ...legacyStarted, step('home'), step('remove', 0, 99), step('remove'), step('torque'), step('remove')
  ], 'oooooo-o--']
];

const WEIGHTS: Record<string, number> = {
  home: 6, editorOpen: 2, editorSave: 2, retire: 1, lot: 2, start: 3, open: 3, scan: 3, torque: 12, confirm: 3,
  agent: 8, resend: 1, advance: 8, restart: 3, check: 5, complete: 6, remove: 1, approvalOpen: 2, approve: 3, legacyTemplate: 1
};

class Command implements AsyncCommand<Record<string, never>, { world: World; steps: Step[] }> {
  constructor(readonly kind: string, readonly values: number[]) {}
  check = () => true;
  async run(_model: Record<string, never>, real: { world: World; steps: Step[] }) {
    const next: Step = [this.kind, this.values];
    real.steps.push(next);
    await execute(real.world, next);
  }
  toString = () => `${this.kind}(${this.values.join(',')})`;
  [fc.cloneMethod]() { return new Command(this.kind, this.values); }
}

const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('組立の操作の組み合わせ', () => {
  const originalUrl = process.env.DATABASE_URL;
  let ready = false;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma: db } = await import('../../lib/prisma.js'));
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerAssemblyRoutes } = await import('../assembly/index.js');
    const { registerTorqueWrenchRoutes } = await import('../torque-wrenches/index.js');
    const { registerKioskAssemblyRecordApprovalAuthRoute } = await import('../kiosk/assembly-record-approval-auth.js');
    const { TorqueWrenchMasterService } = await import('../../services/torque-wrenches/index.js');
    const { configureTestDueManagementAccessPassword } = await import('../../test/due-management-access-password.js');
    const helpers = await import('./helpers.js');

    app = Fastify({ logger: false });
    registerErrorHandler(app);
    await app.register(multipart);
    await app.register(async (api) => {
      await registerAssemblyRoutes(api);
      await registerTorqueWrenchRoutes(api);
      await registerKioskAssemblyRecordApprovalAuthRoute(api, {
        requireClientDevice: async (key: unknown) => ({
          clientDevice: await db.clientDevice.findFirstOrThrow({ where: { apiKey: String(key) } })
        })
      } as never);
    }, { prefix: '/api' });
    await app.ready();
    ready = true;

    await configureTestDueManagementAccessPassword(PASSWORD);
    for (let i = 0; i < 2; i += 1) {
      const device = await helpers.createTestClientDevice();
      devices.push(await db.clientDevice.update({ where: { id: device.id }, data: { name: `${PREFIX}-K${i}` } }));
    }
    for (let i = 0; i < 3; i += 1) {
      const employee = await helpers.createTestEmployee({ displayName: `${PREFIX}-社員${i}`, nfcTagUid: `${PREFIX}-TAG${i}` });
      if (i === 2) await db.employee.update({ where: { id: employee.id }, data: { status: 'INACTIVE' } });
      people.push({ id: employee.id, code: employee.employeeCode, name: employee.displayName, tag: `${PREFIX}-TAG${i}`, active: i < 2 });
    }
    const image = `/test/${PREFIX}.png`;
    ({ id: documentId } = await db.assemblyProcedureDocument.create({
      data: {
        name: `${PREFIX}-手順書`, imageRelativePath: image, status: 'PUBLISHED', publishedAt: new Date(), isActive: true,
        pages: { create: { pageIndex: 0, imageRelativePath: image } }
      }
    }));
    const master = new TorqueWrenchMasterService();
    const model = await master.createModel({
      manufacturer: 'TOHNICHI', modelNumber: `${PREFIX}-W`, torqueMinNm: 10, torqueMaxNm: 50, settingVerificationMode: 'BOLT_CONDITION_ONLY'
    });
    const group = await master.createCapabilityGroup({
      name: `${PREFIX}-G`, nominalDiameter: 'M10', boltLengthMm: 35, material: 'SCM435', strengthClass: '10.9', modelIds: [model.id]
    });
    const serial = `${PREFIX}-S1`;
    const profile = await master.createProfile({
      name: `${PREFIX}-レンチ`, managementNumber: `${PREFIX}-N1`, modelId: model.id, serialNumber: serial,
      storageLocation: 'TalkPlazaF1', calibrationExpiryDate: new Date('2099-12-31')
    });
    wrench = { modelId: model.id, groupId: group.id, profileId: profile.id, serial };
  }, 120_000);

  afterAll(async () => {
    if (ready) {
      const mine = { productNo: { startsWith: PREFIX } };
      const session = { session: mine };
      const templateIds = { templateId: { in: (await db.assemblyTemplate.findMany({ where: { modelCode: { startsWith: PREFIX } }, select: { id: true } })).map((t) => t.id) } };
      await db.assemblyTorqueAgentEvent.deleteMany({ where: { torqueRecord: session } });
      await db.assemblyTorqueRecord.deleteMany({ where: session });
      await db.assemblyTorqueWrenchConfirmation.deleteMany({ where: session });
      await db.assemblyWorkSessionOperatorAccess.deleteMany({ where: session });
      await db.assemblyWorkSessionApproval.deleteMany({ where: session });
      await db.assemblyAreaRestartLog.deleteMany({ where: session });
      await db.assemblyCheckRecord.deleteMany({ where: session });
      await db.assemblyWorkUnitInvalidation.deleteMany({ where: { workIdSnapshot: { startsWith: PREFIX } } });
      await db.assemblyWorkSession.deleteMany({ where: mine });
      await db.assemblyLotSerial.deleteMany({ where: { lot: mine } });
      await db.assemblyLot.deleteMany({ where: mine });
      await db.assemblyWorkUnit.deleteMany({ where: { workId: { startsWith: PREFIX } } });
      await db.assemblyTemplateBolt.deleteMany({ where: templateIds });
      await db.assemblyTemplateArea.deleteMany({ where: templateIds });
      await db.assemblyTemplateProcedureStep.deleteMany({ where: templateIds });
      await db.assemblyTemplateProcedureItem.deleteMany({ where: templateIds });
      await db.assemblyTemplateCheckItem.deleteMany({ where: templateIds });
      await db.assemblyTemplate.deleteMany({ where: { modelCode: { startsWith: PREFIX } } });
      await db.assemblyProcedureDocumentPage.deleteMany({ where: { documentId } });
      await db.assemblyProcedureDocument.deleteMany({ where: { id: documentId } });
      if (wrench) {
        await db.torqueWrenchProfile.deleteMany({ where: { id: wrench.profileId } });
        await db.torqueWrenchCapabilityGroupModel.deleteMany({ where: { capabilityGroupId: wrench.groupId } });
        await db.torqueWrenchCapabilityGroup.deleteMany({ where: { id: wrench.groupId } });
        await db.torqueWrenchModel.deleteMany({ where: { id: wrench.modelId } });
      }
      await db.employee.deleteMany({ where: { nfcTagUid: { startsWith: PREFIX } } });
      await db.clientDevice.deleteMany({ where: { id: { in: devices.map((d) => d.id) } } });
    }
    await app?.close();
    await db?.$disconnect();
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  }, 120_000);

  it.skipIf(REPLAY).each(FIXED)('決まった手順: %s', async (_name, steps, expected) => {
    const world = await newWorld([]);
    let outcome = '';
    for (const s of steps) outcome += await execute(world, s);
    expect(outcome.slice(-expected.length)).toBe(expected);
  }, 60_000);

  it.skipIf(REPLAY)('自動で作る操作の並び', async () => {
    let failure: (ReturnType<typeof describeFailure> & { steps: Step[] }) | null = null;
    let error: string | null = null;
    const arbitraries = Object.entries(WEIGHTS).flatMap(([kind, weight]) => {
      const arbitrary = fc.tuple(fc.nat(7), fc.nat(1_000), fc.nat(1_000), fc.nat(99))
        // 端末はほぼ1台目。2台目と通信の失敗は時々混ぜる。
        .map(([kiosk, choice, variant, loss]) => new Command(kind, [kiosk === 7 ? 1 : 0, choice, variant === 99 ? 98 : variant, loss < 7 ? 0 : loss < 14 ? 1 : 5]));
      return Array<typeof arbitrary>(weight).fill(arbitrary);
    });
    // 時間切れで打ち切った1通りは裏で動き続けるので、後片付けの前に終わりを待つ。
    let running: Promise<void> = Promise.resolve();
    const result = await fc.check(
      fc.asyncProperty(fc.nat(STAGES.length - 1), fc.commands(arbitraries, { maxCommands: MAX_COMMANDS, size: 'max' }), (stage, commands) => (running = (async () => {
        const real = { world: null as unknown as World, steps: [...STAGES[stage]!] };
        try {
          await fc.asyncModelRun(async () => {
            real.world = await newWorld(real.steps);
            return { model: {}, real };
          }, commands);
        } catch (caught) {
          // 縮めた中で一番短い、決まりに反した手順を残す。
          if (!isDefect(caught, real.steps)) error ??= describeFailure(caught).message;
          else if (!failure || real.steps.length < failure.steps.length) failure = { ...describeFailure(caught), steps: [...real.steps] };
          throw caught;
        }
      })())),
      { numRuns: RUNS, seed: SEED, interruptAfterTimeLimit: TIME_LIMIT_MS, markInterruptAsFailure: false, endOnFailure: false }
    );
    await running.catch(() => {});
    if (result.failed && !failure) error ??= describeFailure(result.errorInstance).message;
    emit({ type: 'random', seed: SEED, runs: stats.runs, saves: stats.saves, commands: stats.commands, refused: stats.refused, known: stats.known, interrupted: result.interrupted, failure, error });
    expect(result.failed, JSON.stringify(failure ?? error)).toBe(false);
  }, 900_000);

  it.skipIf(!REPLAY)('渡された手順の再生', async () => {
    for (const { id, steps } of REPLAY!) {
      try {
        await newWorld(steps);
        emit({ type: 'replay', id, ok: true });
      } catch (error) {
        emit({ type: 'replay', id, ok: false, ...describeFailure(error) });
      }
    }
  }, 900_000);
});
