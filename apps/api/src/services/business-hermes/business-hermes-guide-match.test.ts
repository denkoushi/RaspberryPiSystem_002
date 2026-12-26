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
    ['CROP-BOLT', '対象はCROP-BOLTです', true],
    ['CROP-BOLT', 'XCROP-BOLT', false],
    ['CROP-BOLT', 'CROP-BOLT2', false],
    ['CROP-BOLT', 'CROP-BOLT 42Nm M8 24Nm', false]
  ])('%s と %s → %s', (boltSpec, body, expected) => {
    expect(matchesGuideTarget(body, { ...bolt, boltSpec })).toBe(expected);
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
