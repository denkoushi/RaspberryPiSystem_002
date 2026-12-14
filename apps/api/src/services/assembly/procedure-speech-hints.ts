export { toWhisperPrompt } from '../inference/whisper-prompt.js';

export const SPEECH_CHAT_CONTEXT = 'grinding-chat';

// Short vocabulary from procedure-site-context.ts; put likely mishearings last.
export const PROCEDURE_SPEECH_HINTS = {
  // web の apps/web/src/features/voice/voiceNavigation.ts と合わせる。
  'kiosk-navigation': [
    'キット', '組立', '訓練', '組立の訓練', 'チェックシート', '組立のチェックシート',
    '製品構成', '組立の製品構成', '記録確認', '組立の記録確認', '使う', '組立の使う',
    '生産スケジュール', '生産日程', '開いて', 'を開いて', '開く', 'を開く',
    'に移動', 'へ移動', 'に行って', 'を表示', '画面', 'の画面'
  ].join('、'),
  'procedure-assembly': [
    'ベース', 'テーブル', 'スケール', 'リニアモーター', '固定子', 'モータブラケット',
    '支持ブラケット', 'ナットホルダー', 'ストッパー', 'アブソーバー', 'センサードグ',
    'マニホールド', 'グリスニップル', 'エルボユニオン', 'ハーフユニオン', 'ナイロンチューブ',
    'AFF', 'スケールヘッド', 'プラハン', '打ち込み治具', '砥石掛け', 'トルクレンチ',
    '芯振れ', '平行出し', '部組', 'タッチアップ', 'グリスアップ', '反KB', '反M側',
    'ガイドブロック', 'LMレール', 'サドル', 'Cキャップ', 'ボールねじASSY', 'LMガイド', 'シャコマン'
  ].join('、'),
  [SPEECH_CHAT_CONTEXT]: [
    '資源CD', '製番', '伝票', '次工程', '検査', '今日', '何件', 'どこ', '進捗', '履歴',
    '未完了', '完了', '着完', '着の件数', 'まだ着になっていない', '完の件数',
    '研削工程', '研削の予定', '研削の進捗', '研削の着', '研削の完', '着', '完', '研削'
  ].join('、'),
  'procedure-grinding': [
    'ベース', 'サドル', 'スライダー', 'テーブル', '平面研削盤', 'NCプログラム',
    'ワーク', 'ジャッキ', 'ブロック', 'ベタ置き', '締め板', '寸切りボルト',
    'ピン', 'シム', 'ゴムシート', '反り抜きシート', '突き当て面', '直角だし',
    '上面芯出し', 'レベル出し', 'テストインジケータ', 'ダイヤルゲージ', 'Z基準測定',
    '荒加工', '砥石幅', '研削焼け', '逃し', '平面度', '直角度', '幾何公差',
    'シャコマン', 'マグネットチャック', '磁力MAX', 'ヴェッセルコマ', 'イケール', '通りだし'
  ].join('、')
} as const;

/** The words of one hint list; the single place that knows the separator. */
export function getSpeechHintWords(key: keyof typeof PROCEDURE_SPEECH_HINTS): string[] {
  return PROCEDURE_SPEECH_HINTS[key].split('、');
}
