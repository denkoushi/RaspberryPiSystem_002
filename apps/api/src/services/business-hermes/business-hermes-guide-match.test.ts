import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { matchesGuideTarget } from './business-hermes-guide-match.js';

const bolt = {
  boltSpec: 'M8x25',
  nominalTorque: new Prisma.Decimal(24),
  lowerLimit: new Prisma.Decimal(22),
  upperLimit: new Prisma.Decimal(26),
  unit: 'N·m'
};

describe('matchesGuideTarget', () => {
  it.each([
    ['手順3: マーカー3のボルト M8x25 を対角の順に締め付ける。締付トルクは 24 N·m(22〜26 N·m)。', true],
    ['24 N·m で M8x25 を締める。42 N·m で M10x30 を締める。', true],
    ['42 N·m で M8x25 を締める。24 N·m で M10x30 を締める。', false],
    ['M8x25 を仮止め。M10x30 48 N·m', true],
    ['M8x25 を仮止め。M10x30 24 N·m', true],
    ['M8x25、42 Nm; M10x30 24 Nm', false],
    ['42 Nm\nM8x25', false],
    ['M8x25 24〜48 Nm', false],
    ['M8x25 22〜26 N·m', true],
    ['M8x25 24 N·m(22〜26 N·m)', true],
    ['M8x25 22 Nm、26 Nm', false],
    ['M8x25 24±2 N·m', true],
    ['締付トルク 24±2 N·m', true],
    ['24 N·m ±2', true],
    ['M8x25 42±2 N·m', false],
    ['M8x25 42±24 N·m', false],
    ['M8x25 締付トルク(N·m)：42', false],
    ['M8x25 締付トルク(N·m)：24', true],
    ['M8x25 締付トルク 42', false],
    ['M8x25 締付トルク 24', true],
    ['M8x25 トルクレンチ 42', true],
    ['M8x25 締付トルク 2回', true],
    ['M8x25 締付トルク 42 N', false],
    ['M8x25 でブラケット(2 kg)を固定する', true],
    ['M8x25 図3 No.5 参照', true],
    ['M8×25×4本 24 N·m', true],
    ['M8×25 × 6本 24 N·m', true],
    ['M8×4本 24 N·m', true],
    ['M8×16×4本 24 N·m', false],
    ['M8×16 本締め 24 N·m', false],
    ['M8×16 本体に固定 24 N·m', false],
    ['M8×16 個別に締付 24 N·m', false],
    ['M8×25 本締め 24 N·m', true],
    ['M8×1.25 24 N·m', true],
    ['M8×1.25×25 24 N·m', true],
    ['M8×1.25×16 24 N·m', false],
    ['3 M8x25 24 N·m 対角に締付', true],
    ['M8 × 25 を対角に締める', true],
    ['M8X25 ... 24N・m ... M10x30 ... 48 N·m', true],
    ['3 M8x25 42 N·m 対角に締付', false],
    ['手順9: マーカー9の止めねじ M4x6 を 2 N·m で締める。', false],
    ['作業場の清掃は毎週金曜日に行う。', false],
    ['目次', false],
    ['トルクレンチ用ビット(M8用) M8X16 締付トルク 24 N·m', false],
    ['M8x25 42 N·m、M10x30 24 N·m', false],
    ['M8x25 締付トルク 245kgf-om', true],
    ['M8x25 締付トルク 800kgf-om', false],
    ['M8x25 締付トルク 245kgf-xm', false],
    ['M8*25 245kgf-xm 24Nm', true],
    ['ｍ８Ｘ２５ ２２～２６ Ｎ－ｍ', true],
    ['M8 22 N·m', false],
    ['M8 26 N·m', false],
    ['M8 を固定', true],
    ['M8x16 42Nm M8x25 24Nm', true],
    ['M8x16 24Nm', false],
    ['M10 24Nm', false],
    ['24Nm で M8 を固定', true],
    ['42Nm で M8 を固定', false],
    ['22 N-m から 26 N-m', true],
    ['24 N-m', true],
    ['23.9 N-m', false],
    ['M8 24.1 N-m', false],
    ['M8 50 lbf·ft', false],
    ['M8 4本 5 mm', true],
    ['M8 245kgf-xm M10 24Nm', false],
    ['M8x25 42Nm M8x16 24Nm', false]
  ])('%s → %s', (body, expected) => {
    expect(matchesGuideTarget(body, bolt)).toBe(expected);
  });

  it.each([
    ['M5×30 / ステンレス / A2', 'm 5 X 30', true],
    ['M5×30 / ステンレス / A2', 'M5X16', false],
    ['M5', 'M5X16', true],
    ['六角穴付ボルト M8x25', 'M8x25 24 N·m', true],
    ['CROP-BOLT', 'CROP-BOLT を締める。M5×10 は 8 N·m', true],
    ['CROP-BOLT', '対象はCROP-BOLTです', true],
    ['CROP-BOLT', 'XCROP-BOLT', false],
    ['CROP-BOLT', 'CROP-BOLT2', false],
    ['CROP-BOLT', 'CROP-BOLT 42Nm M8 24Nm', false]
  ])('%s と %s → %s', (boltSpec, body, expected) => {
    expect(matchesGuideTarget(body, { ...bolt, boltSpec })).toBe(expected);
  });

  describe('呼びの長さ・本数・後ろの語の組み合わせ', () => {
    const words = ['', '本締め', '締め付け', '締結', '本体に固定', '個別に締付', '別々に締付'];
    const cases = words.flatMap((word) => ['', ' '].flatMap((gap) => [
      // 長さが書いてあれば、本数や後ろの語によらず長さで決まる。
      ...['', '×4本', ' × 4 本', '×4個', '×4箇所'].flatMap((count) => [
        [`M8×25${count}${gap}${word} 24 N·m`, true],
        [`M8×16${count}${gap}${word} 24 N·m`, false],
        [`M8×1.25×25${count}${gap}${word} 24 N·m`, true],
        [`M8×1.25×16${count}${gap}${word} 24 N·m`, false]
      ] as const),
      // 長さが無ければ太さで決まる。
      [`M8${gap}${word} 24 N·m`, true] as const,
      // 「×4本締め」は「4本・締め」とも「長さ4・本締め」とも読めるので止める。
      [`M8×4本${gap}${word} 24 N·m`, gap !== '' || !word.startsWith('締')] as const
    ]));

    it.each(cases)('%s → %s', (body, expected) => {
      expect(matchesGuideTarget(body, bolt)).toBe(expected);
    });
  });

  it.each(['M5×10 4.5±0.5 N·m', 'M5×10 46±5 kgf·cm'])('%s の許容差は比較しない', (body) => {
    expect(matchesGuideTarget(body, {
      ...bolt, boltSpec: 'M5×10', nominalTorque: new Prisma.Decimal(4.5),
      lowerLimit: new Prisma.Decimal(4), upperLimit: new Prisma.Decimal(5)
    })).toBe(true);
  });

  it.each([
    ['46 kgf·cm', true],
    ['46.0 kgf·cm', false],
    ['80 kgf·cm', false],
    ['80kgf-om', false],
    ['M8 4 N-m', false],
    ['M8 4.5 Nm', true]
  ])('4.5 N·m と %s → %s', (body, expected) => {
    expect(matchesGuideTarget(body, {
      ...bolt, nominalTorque: new Prisma.Decimal(4.5), lowerLimit: new Prisma.Decimal(4.2), upperLimit: new Prisma.Decimal(4.8)
    })).toBe(expected);
  });
});
