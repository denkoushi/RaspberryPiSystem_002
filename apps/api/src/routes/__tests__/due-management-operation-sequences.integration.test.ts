/**
 * 納期管理（/kiosk/production-schedule/due-management）の操作の組み合わせ点検。
 * 2台のキオスクが、製番の納期・処理ごとの納期・部品の処理と備考・部品の優先順・本日の対象と計画順・
 * 全体の順位（自動作成を含む）を保存する。行の処理（生産スケジュールの画面）も混ぜる。
 *
 * 画面にない送り方: 無効な日付と処理、製番にない部品、確認済みの印のない保存。
 * 未確認: 実績時間の CSV 取り込み、Mac からの対象端末の指定、順位の locationScoped と一時上書き、
 * 自動作成の並びの中身（成功と重複のなさだけを見る）、順位を変える理由の記録、画面そのものの入力。
 * 結果の行（OPSEQ_RESULT）は operation-sequence-harness.ts が出す。
 */
import { defineOperationSequences } from './operation-sequence-harness.js';
import {
  PRIORITY_REORDER, REMAINING_PROCESSING, expectedSaved, openScheduleWorld, readSaved, selectKinds,
  type Model, type ScheduleWorld,
} from './schedule-operation-sequences.world.js';

defineOperationSequences<Model, ScheduleWorld>({
  title: '納期管理の操作の組み合わせ',
  env: {
    seed: process.env.DUE_MANAGEMENT_SEQUENCE_SEED, runs: process.env.DUE_MANAGEMENT_SEQUENCE_RUNS, maxCommands: process.env.DUE_MANAGEMENT_SEQUENCE_MAX_COMMANDS,
    timeLimit: process.env.DUE_MANAGEMENT_SEQUENCE_TIME_LIMIT_MS, replay: process.env.DUE_MANAGEMENT_SEQUENCE_REPLAY,
  },
  kinds: selectKinds(['seibanDue', 'typeDue', 'partType', 'partNote', 'priorities', 'triage', 'dailyPlan', 'globalRank', 'autoRank', 'rowType']),
  open: () => openScheduleWorld(readSaved, expectedSaved),
  fixed: [
    {
      name: '製番の納期のあとに処理ごとの納期を付け、消すと製番の納期に戻る',
      steps: [
        ['partType', [0, 0, 0, 1]], ['seibanDue', [0, 0, 1]], ['typeDue', [1, 0, 2, 1, 0]], ['resend', [0]],
        ['seibanDue', [0, 0, 1]], ['typeDue', [0, 0, 0, 1, 0]], ['partNote', [1, 0, 0, 1]], ['seibanDue', [1, 0, 0]],
      ],
    },
    {
      name: '優先順・本日の対象・計画順・全体の順位を保存する',
      steps: [
        ['priorities', [0, 0, 2]], ['priorities', [1, 0, 4]], ['triage', [0, 3, 1]], ['triage', [1, 1, 0]],
        ['globalRank', [0, 3]], ['dailyPlan', [1, 2]], ['resend', [0]], ['autoRank', [0]],
      ],
    },
    {
      name: '納期管理で部品の処理を消しても、行に残った処理が有効になる',
      steps: [['rowType', [0, 2, 1]], ['partType', [1, 0, 1, 0]]],
      known: [REMAINING_PROCESSING],
    },
    {
      name: '保存した部品の優先順を入れ替えて保存すると 400 になり、前の順が残る',
      steps: [['priorities', [0, 0, 3]], ['priorities', [0, 0, 2]]],
      known: [PRIORITY_REORDER],
    },
  ],
});
