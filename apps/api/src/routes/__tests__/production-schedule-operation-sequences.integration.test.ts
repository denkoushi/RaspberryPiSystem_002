/**
 * 生産スケジュール（/kiosk/production-schedule と /admin/production-schedule-settings）の操作の組み合わせ点検。
 * 2台のキオスクと管理者が、備考・行の納期・処理・完了・登録製番（版の確認つき）・端末ごとの検索履歴・
 * 処理の選択肢・切削から除く資源・資源コードの対応を保存する。
 *
 * 画面にない送り方: 存在しない行、無効な日付と処理、101文字の備考。
 * 未確認: 手動順番（順位ボードの点検が担当）、製番ボード経由の完了（製番ボードの点検が担当）、CSV の取り込み、
 * 資源コードの対応の CSV 取り込み、同一機種の資源グループ、画面そのものの入力。
 * 結果の行（OPSEQ_RESULT）は operation-sequence-harness.ts が出す。
 */
import { defineOperationSequences } from './operation-sequence-harness.js';
import {
  REMAINING_PROCESSING, expectedSaved, openScheduleWorld, readSaved, selectKinds,
  type Model, type ScheduleWorld,
} from './schedule-operation-sequences.world.js';

defineOperationSequences<Model, ScheduleWorld>({
  title: '生産スケジュールの操作の組み合わせ',
  env: {
    seed: process.env.PRODUCTION_SCHEDULE_SEQUENCE_SEED, runs: process.env.PRODUCTION_SCHEDULE_SEQUENCE_RUNS, maxCommands: process.env.PRODUCTION_SCHEDULE_SEQUENCE_MAX_COMMANDS,
    timeLimit: process.env.PRODUCTION_SCHEDULE_SEQUENCE_TIME_LIMIT_MS, replay: process.env.PRODUCTION_SCHEDULE_SEQUENCE_REPLAY,
  },
  kinds: selectKinds(['note', 'rowDue', 'rowType', 'completion', 'toggle', 'searchReload', 'searchSave', 'searchHistory', 'typeOptions', 'resourceCategories', 'codeMappings']),
  open: () => openScheduleWorld(readSaved, expectedSaved),
  fixed: [
    {
      name: '備考・納期・処理を保存して消し、完了して戻す',
      steps: [
        ['note', [0, 0, 1]], ['rowDue', [0, 0, 1]], ['rowType', [1, 0, 1]], ['resend', [0]], ['completion', [1, 0, 0]],
        ['toggle', [0, 0]], ['note', [1, 0, 0]], ['rowDue', [1, 0, 0]], ['rowType', [0, 0, 0]],
      ],
    },
    {
      name: '古い版の登録製番は断り、読み直すと保存できる',
      steps: [['searchSave', [0, 1]], ['searchSave', [1, 2]], ['searchReload', [1]], ['searchSave', [1, 3]], ['resend', [0]]],
    },
    {
      name: '同じ部品の別の行の処理を消すと、残った行の処理が有効になる',
      steps: [['rowType', [0, 0, 1]], ['rowType', [0, 1, 1]], ['rowType', [0, 0, 0]]],
      known: [REMAINING_PROCESSING],
    },
  ],
});
