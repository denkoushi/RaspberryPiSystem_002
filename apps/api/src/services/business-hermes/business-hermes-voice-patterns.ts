import { RESULT_COUNT_PATTERN } from './business-hermes-mcp.service.js';

const records = ['originDepartmentName', 'partNumber', 'nonconformityNo', 'machineName', 'limit', 'period'] as const;
const instructions = ['partNumber', 'shootingTarget'] as const;
export const voiceWords = {
  phrasing: ['の', 'は', 'を', 'に', 'で', 'が', 'です', 'か', '教えて', 'ください', 'お願いします', '見せて', '探して', '調べて'],
  complex: /何件|比較|比べ|集計/u,
  count: RESULT_COUNT_PATTERN,
  machine: '機種', number: '不適合番号', numberSubject: '不適合'
};
const board = ['seiban', 'period'] as const;

// subject は各組から1語ずつ必要。requireAny は実際に読んだ語・条件から1つ必要。
// Each entry declares its vocabulary examples and the conditions to read, independently of how it is answered.
export const voicePatterns = {
  grinding_schedule: {
    subject: [['研削', '研削工程'], ['予定', '順番', '次', '終わらせる']], qualifiers: ['やる', '部品', '製番'],
    requireAny: ['予定', '順番', '部品', '製番'],
    description: '研削の予定・研削の順番・研削で次にやる部品や製番',
    fields: board, restatement: '研削の今の予定',
    examples: ['今日の研削の予定を教えて', '研削で今日終わらせる製番は', '研削の予定は']
  },
  grinding_arrived: {
    subject: [['研削', '研削工程'], ['着いている', '届いている', '待っている', '待ち']], qualifiers: ['部品', '製番'],
    description: '研削工程に着いている(届いている、待っている)部品',
    fields: board, restatement: '研削に着いている部品', examples: ['研削に着いている部品は']
  },
  nonconformity: {
    subject: [[voiceWords.numberSubject]], requireAny: records, qualifiers: ['原因', '処置', '内容'],
    description: '品番や部品の不適合、その原因や処置',
    fields: records, restatement: '不適合',
    examples: ['品番 MD000006698 の不適合は', '品番 MD100197850 の不適合の処置を教えて', '最近の不適合3件']
  },
  work_instruction: {
    subject: [['作業要領', '要領書', '作業手順']], qualifiers: ['切削', '研削'],
    description: '品番や工程の作業要領・要領書・作業手順',
    fields: instructions, requireAny: instructions, restatement: '作業要領', examples: ['品番 0003203377 の切削の作業要領']
  },
  record_search: {
    subject: [['資料', '事例', '記録', '手順書']], requireAny: records, qualifiers: [],
    description: '資料・事例など、記録を探す質問',
    fields: records, restatement: '記録検索', examples: ['過去の事例を調べて', '砥石の交換の資料を探して', '手順書を探して']
  },
  operation_guide: {
    subject: [['画面', 'アプリ', 'システム', 'チップ', '製番ボード'], ['操作', 'やり方', '操作方法']], qualifiers: ['登録'],
    description: 'このシステムの画面やアプリの操作のやり方',
    fields: [], restatement: '操作方法', examples: ['チップの登録手順は', '製番ボードで順位を変えるには']
  },
  complex: {
    subject: [], qualifiers: [],
    description: '上の種類の集計・比較や、複数の種類にまたがる質問',
    fields: [...records, 'shootingTarget', 'seiban'], restatement: '集計・比較',
    examples: ['先月の不適合は何件', '品番3つの不適合を比べて']
  },
  unclear: {
    subject: [], qualifiers: [],
    description: '聞き取りが崩れて質問として意味が通らない発言(同じ言葉の繰り返しなど)。短くても直前の質問の続きとして読めるなら unclear にしない',
    fields: [], restatement: '聞き取れなかった発言', examples: []
  },
  unsupported: {
    subject: [], qualifiers: [],
    description: '上のどれにも当たらない',
    fields: ['seiban'], restatement: '対象外の質問', examples: ['製番 BA1S2025 の納期はいつ', '持ち出し中の工具は', '明日の天気は']
  }
} as const;

export type VoiceQuestionType = keyof typeof voicePatterns;
export const VOICE_QUESTION_TYPES = Object.keys(voicePatterns) as [VoiceQuestionType, ...VoiceQuestionType[]];
