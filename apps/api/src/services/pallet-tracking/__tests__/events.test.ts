import { describe, expect, it, vi } from 'vitest';

import { computeEvents } from '../events.js';
import type { TimelineSample } from '../events.js';

// 計算の量を数えるため、中央値に渡した値の個数を足し上げる(値は元の関数のまま)
const medianWork = vi.hoisted(() => ({ values: 0 }));
vi.mock('../../part-measurement/self-inspection-reduction/reduction-stats.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../part-measurement/self-inspection-reduction/reduction-stats.js')>();
  return {
    ...original,
    median: (values: number[]) => {
      medianWork.values += values.length;
      return original.median(values);
    },
  };
});

/** 5 秒ごとのサンプル。pos(t) は足元の位置、load(t) は載り具合。 */
function series(object: number, from: number, to: number, pos: (t: number) => [number, number], load: (t: number) => number): TimelineSample[] {
  const out: TimelineSample[] = [];
  for (let t = from; t <= to; t += 5) {
    const [x, y] = pos(t);
    out.push({ object, camera: 0, t, box: [x - 0.05, y - 0.1, x + 0.05, y], load: load(t), xMm: null, yMm: null });
  }
  return out;
}

describe('computeEvents', () => {
  it('停止・移動・置かれた・運び出しを出す', () => {
    // 0〜600 秒止まる → 600〜660 秒で右へ動く → 1200 秒まで止まる → 見えなくなる
    const pos = (t: number): [number, number] => [0.2 + Math.min(Math.max(t - 600, 0), 60) * 0.005, 0.5];
    const ev = computeEvents({ samples: series(0, 0, 1200, pos, () => 0.05), calibrated: false, rangeSec: 3600, rangeEndIsNow: false });
    expect(ev.placed).toEqual([{ object: 0, t: 0 }]);
    expect(ev.removed).toEqual([{ object: 0, t: 1200 }]);
    expect(ev.moves).toHaveLength(1);
    expect(ev.moves[0].s).toBeGreaterThanOrEqual(595);
    expect(ev.moves[0].e).toBeLessThanOrEqual(665);
    expect(ev.stops.map((s) => [s.s, s.e])).toEqual([[0, ev.moves[0].s], [ev.moves[0].e, 1200]]);
  });

  it('前から見えていた物と、今もまだ見えなくなったばかりの物には印を付けない', () => {
    const ev = computeEvents({
      samples: series(0, 0, 3500, () => [0.5, 0.5], () => 0.05), calibrated: false, rangeSec: 3600, rangeEndIsNow: true,
      seenBefore: new Set([0]),
    });
    expect(ev.placed).toEqual([]);
    expect(ev.removed).toEqual([]);
  });

  it('近くの2つで A が減り B が増えたら載せ替えを1件出す', () => {
    const a = series(0, 0, 1800, () => [0.3, 0.5], (t) => (t < 600 ? 0.08 : t < 900 ? 0.08 - ((t - 600) / 300) * 0.04 : 0.04));
    const b = series(1, 0, 1800, () => [0.45, 0.5], (t) => (t < 650 ? 0.02 : t < 950 ? 0.02 + ((t - 650) / 300) * 0.04 : 0.06));
    const ev = computeEvents({ samples: [...a, ...b], calibrated: false, rangeSec: 1800, rangeEndIsNow: false });
    expect(ev.transfers).toHaveLength(1);
    expect(ev.transfers[0]).toMatchObject({ from: 0, to: 1 });
    expect(ev.transfers[0].s).toBeLessThan(900);
    expect(ev.transfers[0].e).toBeGreaterThan(650);
  });

  it('遠く離れた2つの増減は載せ替えにしない', () => {
    const a = series(0, 0, 1800, () => [0.05, 0.5], (t) => (t < 600 ? 0.08 : 0.04));
    const b = series(1, 0, 1800, () => [0.95, 0.5], (t) => (t < 650 ? 0.02 : 0.06));
    expect(computeEvents({ samples: [...a, ...b], calibrated: false, rangeSec: 1800, rangeEndIsNow: false }).transfers).toEqual([]);
  });

  it('床合わせがあれば mm で判定し、場所の名前を付ける', () => {
    const samples = series(0, 0, 600, () => [0, 0], () => 0.05).map((s) => ({ ...s, xMm: 1000, yMm: 2000 }));
    const ev = computeEvents({ samples, calibrated: true, rangeSec: 600, rangeEndIsNow: false, zoneOf: (x, y) => (x === 1000 && y === 2000 ? '切削' : null) });
    expect(ev.stops).toEqual([{ object: 0, s: 0, e: 600, zone: '切削' }]);
  });

  it('見えていない時間は停止に数えない', () => {
    const samples = [...series(0, 0, 300, () => [0.5, 0.5], () => 0.05), ...series(0, 3900, 4200, () => [0.5, 0.5], () => 0.05)];
    const ev = computeEvents({ samples, calibrated: false, rangeSec: 4200, rangeEndIsNow: false });
    expect(ev.stops.map((s) => [s.s, s.e])).toEqual([[0, 300], [3900, 4200]]);
  });

  it('床合わせが無いとき、別のカメラの座標を1本の動きとして混ぜない', () => {
    const cam0 = series(0, 0, 600, () => [0.1, 0.5], () => 0.05);
    const cam1 = series(0, 0, 600, () => [0.9, 0.5], () => 0.05).map((s) => ({ ...s, camera: 1 }));
    const ev = computeEvents({ samples: [...cam0, ...cam1], calibrated: false, rangeSec: 600, rangeEndIsNow: false });
    expect(ev.moves).toEqual([]);
  });

  it('止まっている物の小さな揺れを移動にしない', () => {
    const jitter = series(0, 0, 600, (t) => [0.5 + ((t / 5) % 2 ? 0.02 : 0), 0.5], () => 0.05);
    expect(computeEvents({ samples: jitter, calibrated: false, rangeSec: 600, rangeEndIsNow: false }).moves).toEqual([]);
  });

  it('計算の量は時間帯の長さにほぼ比例する(12時間・12個)', () => {
    // 壁時計の時間は CI の機械で変わるので、中央値に渡した値の個数で比べる。
    // 時間帯を倍にして量が倍程度なら比例、4 倍近くなら長さの 2 乗で増えている。
    const work = (hours: number): number => {
      const samples = Array.from({ length: 12 }, (_, o) => series(o, 0, hours * 3600, () => [o / 12, 0.5], (t) => 0.05 + (t % 600) / 60000)).flat();
      medianWork.values = 0;
      computeEvents({ samples, calibrated: false, rangeSec: hours * 3600, rangeEndIsNow: true });
      return medianWork.values;
    };
    const half = work(6);
    const full = work(12);
    expect(half).toBeGreaterThan(0);
    expect(full / half).toBeLessThan(2.5);
  });
});
