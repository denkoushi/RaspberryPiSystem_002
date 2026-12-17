import { JST_OFFSET_MS } from '../../../lib/jst-date.js';
import type { PagePart, WeeklySummaryPageData } from './page-data.js';

/** 印の言葉は PDF の凡例(assets/pages.js)と同じにする。 */
const COVERAGE_LEGEND: Readonly<Record<string, string>> = {
  done: '検査済み', wip: '検査中', miss: '加工済み・未検査', missm: '加工済み(手動)・未検査', todo: '加工前',
  nd: '検査図面なし・加工済み', nt: '検査図面なし・加工前', before: '検査図面登録前に加工', none: 'この製番に無い工程',
};
const MACHINE_LEGEND: Readonly<Record<string, string>> = { o: '正常', a: '異常', u: '未使用' };
const RIGGING_LEGEND: Readonly<Record<string, string>> = { o: '正常', a: '異常' };
const INSTRUMENT_LEGEND: Readonly<Record<string, string>> = { t: '持ち出し', r: '持ち出し・返却' };
const CHECK_WORD = { ok: '満たす', ng: '満たさない', hold: '保留' } as const;
const FREQUENCY_ORDER = ['検査頻度を増やすべき', '検査頻度は現状維持', '検査頻度を減らすべき', '検査頻度は判定できない'] as const;

const round = (value: number | null | undefined, digits: number) => (value == null ? null : Number(value.toFixed(digits)));
const jstMinute = (iso: string) => new Date(Date.parse(iso) + JST_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ');
const byDay = (cells: Record<string, string>, legend: Readonly<Record<string, string>>) =>
  Object.fromEntries(Object.keys(cells).sort().map((day) => [day, legend[cells[day]!] ?? cells[day]!]));

function frequency(part: PagePart): (typeof FREQUENCY_ORDER)[number] {
  if (part.verdict === 'reduce') return '検査頻度を減らすべき';
  if (part.verdict === 'restore' && part.target) return '検査頻度を増やすべき';
  if (part.verdict === 'unjudgeable') return '検査頻度は判定できない';
  return '検査頻度は現状維持';
}

/** PDF と同じ pageData から、AI が読みやすい JSON を作る(PDF に無い情報は足さない。人の名前は元から無い)。 */
export function buildWeeklySummaryJson(data: WeeklySummaryPageData) {
  const { self, labels, daily, thresholds, resourceNames } = data;
  const few = thresholds.few;
  const inv = data.inventory;
  const inventoryRow = (row: typeof inv.low[number]) => ({
    名前: row.name, 型式: row.model, 週ごとの持出: row.weekly, 計: row.issued,
    在庫: row.stock, 発注点: row.reorderPoint, 最終持出: row.lastIssued,
  });
  return {
    説明: {
      週次サマリー: '自主検査・機種別自主検査状況・日常点検・在庫の持出の週ごとのまとめと機器台帳。同じ内容の PDF が人の閲覧用。',
      在庫: '発注点以下の在庫は在庫と発注点の差が最小の区画の値。持出の多い品目と12週持出なしは三島の全区画の合計。',
      期間: { 自主検査: labels.selfPeriod, 機種別自主検査状況: `${labels.asOf} 時点`, 日常点検: labels.dailyPeriod, 在庫の持出: labels.inventoryPeriod },
      日時: '日本時間(JST)',
      Cpk: `工程能力指数。測定箇所ごとに平均とばらつき(標準偏差)から計算する。品目の Cpk は測定箇所のうち最も低い値。${thresholds.cpk} 以上で、他の条件も満たせば検査頻度を減らせる。測定が1か所${few}個未満、または値がすべて同じなら null(計算できない)。片側公差では Cp は null。`,
      判定: [...FREQUENCY_ORDER],
      条件の値: '満たす / 満たさない / 保留(測定が足りないなど、まだ決められない)',
      作業者と検査員の差: `公差幅に対する割合(%)。${round(thresholds.gap * 100, 1)}% 以下が条件。`,
      寸法の安定: `値の動きが公差幅の${round(thresholds.drift * 100, 1)}% 未満が条件。`,
      機種別自主検査状況の印: Object.values(COVERAGE_LEGEND),
      加工機日常点検の印: [...Object.values(MACHINE_LEGEND), '記録なし'],
      吊り具日常点検の印: [...Object.values(RIGGING_LEGEND), '記録なし'],
      計測機器持出状況の印: [...Object.values(INSTRUMENT_LEGEND), '記録なし'],
      日ごと: '記録のない日は載せない(記録なし)。',
    },
    自主検査: self.parts.map((part) => ({
      部品名: part.name,
      品番: part.fhincd,
      機種: part.machine,
      工程: part.process,
      機械: resourceNames[part.resourceCd] ?? part.resourceCd,
      判定: frequency(part),
      今の検査頻度: part.level,
      変更先: part.verdict === 'restore' || part.verdict === 'reduce' ? part.target : null,
      品目のCpk: part.sampleCount >= few ? round(part.worstCpk, 2) : null,
      Cpkが最も低い測定箇所: part.worstItem ?? null,
      ロット数: part.lotList.length,
      '1か所の測定数': part.sampleCount,
      続けて合格したロット数: part.streak,
      公差外の数: part.oot,
      不適合の数: part.nonconf,
      前の期間の品目のCpk: round(part.prevWorstCpk, 2),
      条件: {
        '1か所の測定数': CHECK_WORD[part.checks.sample],
        Cpk: CHECK_WORD[part.checks.cpk],
        続けて合格: CHECK_WORD[part.checks.streak],
        寸法の安定: CHECK_WORD[part.checks.drift === 'ng' ? 'ng'
          : part.items.length > 0 && part.items.every((item) => item.shift != null) ? 'ok' : 'hold'],
        作業者と検査員の差: CHECK_WORD[part.checks.gap],
        '公差外・不適合': CHECK_WORD[part.checks.quality],
      },
      測定箇所: part.items.map((item) => {
        const enough = item.n >= few && Boolean(item.sd);
        return {
          名前: item.label,
          公差の下限: item.oneSided ? null : item.lo,
          公差の上限: item.hi,
          測定数: item.n,
          平均: round(item.mean, item.dp + 1),
          標準偏差: round(item.sd, item.dp + 2),
          最小: item.min ?? null,
          最大: item.max ?? null,
          Cp: enough && !item.oneSided ? round(item.cp, 2) : null,
          Cpk: enough ? round(item.cpk, 2) : null,
          公差外の数: item.oot,
          '作業者と検査員の差(%)': item.gap == null ? null : round(item.gap * 100, 1),
          測定値: item.pts.map((point) => ({ ロット完了日時: jstMinute(part.lotList[point.lot]!.at), 値: point.v })),
        };
      }),
    })),
    機種別自主検査状況: data.coverage.machines.map((machine) => ({
      機種: machine.m,
      列: machine.cols.map(({ nm, h, pg, dr }) => ({ 部品名: nm, 品番: h || null, 機械: pg, 検査図面: dr })),
      製番: machine.rows.map(({ s, cells }) => ({ 製番: s, 状況: cells.map((cell) => COVERAGE_LEGEND[cell] ?? cell) })),
    })),
    日常点検: {
      日付: [...daily.days],
      加工機: daily.m.map(({ no, nm, cl, c, ab }) => ({
        管理番号: no, 名前: nm, 種類: cl, 日ごと: byDay(c, MACHINE_LEGEND),
        異常: ab.map(([day, items]) => ({ 日付: day, 点検項目: [...items] })),
      })),
      吊り具: daily.g.map(({ k, nm, loc, c }) => ({ 管理番号: k, 名前: nm, 置き場: loc, 日ごと: byDay(c, RIGGING_LEGEND) })),
      計測機器: daily.k.map(({ k, nm, c }) => ({ 管理番号: k, 名前: nm, 日ごと: byDay(c, INSTRUMENT_LEGEND) })),
    },
    在庫の持出: {
      [`${inv.lastWeekLabel}の持出`]: inv.weeks.at(-1)!.issued,
      [inv.previousWeekLabel]: inv.weeks.at(-2)!.issued,
      '12週の持出': inv.total,
      持出品目数: inv.itemCount - inv.idle.length,
      発注点以下品目数: inv.low.length,
      '12週持出なし品目数': inv.idle.length,
      全品目数: inv.itemCount,
      週ごとの持出: inv.weeks.map(w => ({ 週開始: w.weekStart, 持出: w.issued })),
      加工機ごとの持出: inv.machines.map(m => ({ 加工機: m.name, 持出: m.issued })),
      発注点以下: inv.low.map(inventoryRow),
      持出の多い品目: inv.top.map(inventoryRow),
      '12週持出なし': inv.idle.map(row => ({ 名前: row.name, 型式: row.model, 在庫: row.stock })),
    },
    機器台帳: {
      端末: data.ledger.clients.map(({ group, name, body, cpu, memory, storage, storageType, capacity }) => ({
        区分: group, 端末: name, 本体: body, CPU: cpu, メモリ: memory, ストレージ: storage, 種類: storageType, 容量: capacity,
      })),
      ネットワーク機器: data.ledger.network.map(({ role, maker, model, spec }) => ({
        役割: role, メーカー: maker, 型番: model, 規格: spec,
      })),
    },
  };
}
