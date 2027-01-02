/**
 * 進捗一覧（/kiosk/production-schedule/progress-overview）の操作の組み合わせ点検。
 * 進捗一覧の画面は読むだけで、書き込みを持たない。そのため、一覧に出る内容を変える関連の操作
 * （登録製番、完了、製番の納期、処理ごとの納期、行と部品の処理、切削から除く資源）を混ぜ、毎回の手順のあとに
 * 2台の一覧が、保存した内容から独立に組み立てた一覧と一致することを確かめる。保存内容そのものも照らす。
 *
 * 未確認: 機種名、資源の表示名、CSV の取り込みで行が落ちた時の表示、画面内の製番の絞り込み。
 * 結果の行（OPSEQ_RESULT）は operation-sequence-harness.ts が出す。
 */
import { defineOperationSequences } from './operation-sequence-harness.js';
import {
  expectedSaved, DUE_TARGET_RACE, SPLIT_PROCESSING, openScheduleWorld, readSaved, selectKinds,
  type Model, type ScheduleWorld,
} from './schedule-operation-sequences.world.js';

const day = (value: string | null) => value?.slice(0, 10) ?? null;
type Seiban = { fseiban: string; dueDate: string | null; parts: Array<{ fhincd: string; dueDate: string | null; processes: Array<{ rowId: string; isCompleted: boolean }> }> };
const shape = (list: Seiban[]) => list.map((s) => ({
  fseiban: s.fseiban, dueDate: day(s.dueDate),
  parts: s.parts.map((p) => ({ fhincd: p.fhincd, dueDate: day(p.dueDate), processes: p.processes.map((x) => ({ rowId: x.rowId, isCompleted: x.isCompleted })) })),
}));

async function readOverview(world: ScheduleWorld) {
  const screens = [];
  for (const terminal of [0, 1]) {
    const out = await world.call(terminal, 'GET', '/progress-overview');
    if (out.status !== 200) throw new Error(`決まりD[一覧が読めない]: ${out.status} ${JSON.stringify(out.body)}`);
    const overview = out.body.overview;
    screens.push({ registered: overview.registeredFseibans, scheduled: shape(overview.scheduled), unscheduled: shape(overview.unscheduled) });
  }
  return { saved: await readSaved(world), screens };
}

/** 納期のある製番は納期順、同じ日と納期のない製番は登録順。部品は納期順、次に品番。 */
function expectedOverview(world: ScheduleWorld, m: Model) {
  const late = (due: string | null) => due ?? '9999-99-99';
  const seibans = m.shared.map((fseiban) => {
    const s = world.seibans.indexOf(fseiban);
    const parts = world.fhincds.flatMap((fhincd) => {
      const indexes = world.rows.flatMap((r, i) => (r.seiban === s && r.fhincd === fhincd ? [i] : []));
      const processes = indexes
        .filter((i) => !m.excluded?.includes(world.rows[i]!.resourceCd.toUpperCase()))
        .map((i) => ({ rowId: world.rows[i]!.id, isCompleted: m.rows[i]!.done }));
      if (!processes.length) return [];
      const type = m.partType[fhincd] ?? indexes.map((i) => m.rows[i]!.type).find(Boolean);
      return [{ fhincd, dueDate: (type ? m.typeDue[`${s}|${type}`] : undefined) ?? m.seibanDue[s] ?? null, processes }];
    });
    parts.sort((a, b) => late(a.dueDate).localeCompare(late(b.dueDate)));
    return { fseiban, dueDate: m.seibanDue[s] ?? null, parts };
  });
  const scheduled = seibans.filter((s) => s.dueDate).sort((a, b) => a.dueDate!.localeCompare(b.dueDate!));
  const screen = { registered: m.shared, scheduled, unscheduled: seibans.filter((s) => !s.dueDate) };
  return { saved: expectedSaved(world, m), screens: [screen, screen] };
}

defineOperationSequences<Model, ScheduleWorld>({
  title: '進捗一覧の操作の組み合わせ',
  env: {
    seed: process.env.PROGRESS_OVERVIEW_SEQUENCE_SEED, runs: process.env.PROGRESS_OVERVIEW_SEQUENCE_RUNS, maxCommands: process.env.PROGRESS_OVERVIEW_SEQUENCE_MAX_COMMANDS,
    timeLimit: process.env.PROGRESS_OVERVIEW_SEQUENCE_TIME_LIMIT_MS, replay: process.env.PROGRESS_OVERVIEW_SEQUENCE_REPLAY,
  },
  kinds: selectKinds(['searchReload', 'searchSave', 'completion', 'toggle', 'seibanDue', 'typeDue', 'partType', 'rowType', 'resourceCategories', 'splitProcessing', 'splitDueDate']),
  open: () => openScheduleWorld(readOverview, expectedOverview),
  fixed: [
    {
      name: '製番を登録し、納期・処理ごとの納期・完了・除く資源が一覧に出る',
      steps: [
        ['searchSave', [0, 4]], ['rowType', [0, 0, 1]], ['seibanDue', [1, 1, 2]], ['typeDue', [0, 0, 1, 1, 0]],
        ['completion', [0, 1, 0]], ['resourceCategories', [0, 0]], ['toggle', [1, 3]], ['searchSave', [0, 0]],
      ],
    },
    {
      name: '行の処理の解除の途中に処理ごとの納期が入ると、行の一部だけに納期が入る',
      steps: [['rowType', [0, 1, 1]], ['splitProcessing', [0]]],
      known: [SPLIT_PROCESSING],
    },
    {
      name: '処理ごとの納期の保存の途中に処理が解除されると、成功でも行に納期が付かない',
      steps: [['rowType', [0, 0, 1]], ['typeDue', [0, 0, 1, 1, 0]], ['splitDueDate', [0]]],
      known: [DUE_TARGET_RACE],
    },
  ],
});
