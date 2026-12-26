import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { hasUnsupportedTorque as check } from './business-hermes-guide-torque.js';

const bolt = (unit = 'N·m', boltSpec = 'M8x25') => ({
  boltSpec,
  nominalTorque: new Prisma.Decimal('24.000000'),
  lowerLimit: new Prisma.Decimal(22),
  upperLimit: new Prisma.Decimal(26),
  unit
});

const hasUnsupportedTorque = (message: string, target: ReturnType<typeof bolt>, body: string, context: string[] = []) =>
  check(message, target, body, ['3', target.boltSpec, 'TEST-0001', 'bolt-3', ...context]);

describe('hasUnsupportedTorque', () => {
  it.each([
    '現在の対象はボルト3（markerNo 3、M8x25）です。締付トルクは25 N·m（下限22・上限26 N·m）で管理します。',
    '締付トルクは25 N·m、規格は22〜26 N·mです。',
    '締付トルクは24 N·m（20〜26 N·m）です。',
    '締付トルクは24 N·m（下限20、上限26 N·m）です。',
    '締付トルクは２５Ｎ・ｍです。',
    '締付トルク25Nmで締めます。',
    '25 nmで本締めします。',
    '25 N·mmで締めます。',
    '25ニュートンメートルで締めます。',
    '締付トルクは25です。',
    '締付トルクは25かもしれません。',
    '締付トルクの目安は25です。',
    '締付トルクは24〜25です。',
    '締付トルクは3です。',
    '目標値は25です。',
    'ボルトを25で締め付けてください。',
    '25（22〜26 N·m）で締め付けてください。',
    '25、22、26 N·mです。',
    '締付トルクは−24 N·mです。',
    '締付トルクは24±3 N·mです。',
    '締付トルクは24 kgf·cmです。',
    '締付トルクは24 kN·mです。',
    '締付トルクは24 lbf·ftです。',
    '締付トルクは25 N×mです。',
    '範囲は22 N·m-25 N·mです。',
    '範囲は22 Nm-25です。',
    '範囲は22 N-m-25です。',
    '25 N/mで締めます。',
    '25 newton metersで締めます。',
    '締付トルクは24 ft·lbです。',
    '基準値は25 Nです。',
    '25 Nで締めてください。',
    '24 Nで締めてください。',
    'トルクは25 kgです。',
    '25 kgで締めてください。',
    '締付トルクは24ポンドです。',
    '締付トルクは25 mmです。',
    '25 cm·kgfで締めます。',
    'M8 x 25 N·mで締めます。',
    'ボルト25を締めます。',
    '次は25を使います。',
    '25 本締めします。'
  ])('裏付けの無いトルクを見つける: %s', (message) => {
    expect(hasUnsupportedTorque(message, bolt(), '目次')).toBe(true);
  });

  it.each([
    '現在の対象はマーカー3のボルト（M8x25）です。締付トルクは24 N·m（22〜26 N·m）です。',
    '現在の対象はTEST-0001のボルト3（bolt-3、M8 x 25）です。24（22〜26 N·m）で締めてください。',
    '締付トルクは正式値で、基準値24、下限22、上限26 N·mです。',
    '締付トルクは 24.0 N-m（22-26 N-m）です。',
    '締付トルクは24±2 N·mです。',
    'ボルトM8x25 - 24 N·mで締め付けます。',
    'M8x25 を対角の順に締め、トルクを2回確認し、4本とも合いマークを見ます。',
    '範囲は22 N·m-26 N·mです。',
    '次の値で締めます。 - 24 N·m',
    '次の値で締めます: - 24 N·m',
    'トルクレンチは5 mm差し込みます。',
    '2つの部品を3点で支え、1周目は仮締め、2周目に24 N·mで締めます。',
    '対象はボルトNo.3、マーカー番号3です。24 N·mで締めます。',
    '対象を確認してください。'
  ])('正しい案内は通す: %s', (message) => {
    expect(hasUnsupportedTorque(message, bolt(), '目次')).toBe(false);
  });

  it('手順本文だけにあるトルクは、基準値と並べて示すときだけ認める', () => {
    const body = '1 M6x20 10 N·m 2 M10x30 42 N・m';
    expect(hasUnsupportedTorque('手順書の42 N·mと異なるため、24 N·mで案内します。', bolt(), body)).toBe(false);
    expect(hasUnsupportedTorque('締付トルクは42 N·mです。', bolt(), body)).toBe(true);
  });

  it('手順本文にある手順やマーカーの番号は、名前の後だけ認める', () => {
    const body = '手順25: マーカー9の止めねじ M4x6 を 2 N·m で締める。';
    expect(hasUnsupportedTorque('手順25に従い24 N·mで締めます。手順書はマーカー9・M4x6・2 N·mです。', bolt(), body)).toBe(false);
    expect(hasUnsupportedTorque('手順7に従い24 N·mで締めます。', bolt(), body)).toBe(true);
    expect(hasUnsupportedTorque('25で締めます。', bolt(), body)).toBe(true);
  });

  it('手順本文のボルトの呼びの書き方が違っても通す', () => {
    expect(hasUnsupportedTorque('M8×25を24 N·mで締めます。', bolt(), '3 M8×25 24 N·m')).toBe(false);
    expect(hasUnsupportedTorque('M8 x 25を24 N·mで締めます。', bolt(), 'M8 を締める')).toBe(false);
    expect(hasUnsupportedTorque('M8×25を25 N·mで締めます。', bolt(), '3 M8×25 24 N·m')).toBe(true);
  });

  it('手順本文のトルクではない数を、トルクの裏付けにしない', () => {
    const body = '3 M8x25 を締める。使用温度の下限25 ℃。';
    expect(hasUnsupportedTorque('締付トルクは25 N·mです。', bolt(), body)).toBe(true);
    expect(hasUnsupportedTorque('24 N·mです。25で締めます。', bolt(), body)).toBe(true);
    expect(hasUnsupportedTorque('24 N·mで締めます。使用温度は25 ℃以上です。', bolt(), body)).toBe(false);
  });

  it('案内役に渡した製番や文書名の数は認めるが、トルクの裏付けにはしない', () => {
    const context = ['20261225', '2号機', '手順書 25', 'ABC-0027'];
    expect(hasUnsupportedTorque('対象:・ABC-0027 と **ABC-0027** を24 N·mで締めます。', bolt(), '目次', context)).toBe(false);
    expect(hasUnsupportedTorque('製番 20261225 の対象です。24 N·mで締めます。', bolt(), '目次', context)).toBe(false);
    expect(hasUnsupportedTorque('製番 20261299 の対象です。24 N·mで締めます。', bolt(), '目次', context)).toBe(true);
    expect(hasUnsupportedTorque('締付トルクは25です。', bolt(), '目次', context)).toBe(true);
    for (const code of ['M-0025', 'CM-0025', 'ABC-0025']) {
      expect(hasUnsupportedTorque(`${code} を24 N·mで締めます。`, bolt(), '目次', [code])).toBe(false);
      expect(hasUnsupportedTorque('25で締めます。', bolt(), code, [code])).toBe(true);
    }
  });

  it.each([
    ['M5×10 / 炭素鋼 / 12.9', 'M5×10 炭素鋼 強度区分12.9です。24 N·mで締めます。', false],
    ['M5×10 / 炭素鋼 / 12.9', 'M5×10 炭素鋼 強度区分12.9で締めます。', true],
    ['M10x35 SCM435 10.9', 'M10x35(SCM435/10.9)を24 N·mで締めます。', false]
  ])('%s の強度区分と締付値を区別する %s', (spec, message, expected) => {
    expect(hasUnsupportedTorque(message, bolt('N·m', spec), '')).toBe(expected);
  });

  it('文書名の数を締付値として通さない', () => {
    expect(hasUnsupportedTorque('締付トルク 42 を指定します。', bolt(), '', ['締付トルク / 42'])).toBe(true);
  });

  it('呼びの書き方を変えても通し、強度区分をトルクの裏付けにはしない', () => {
    const target = bolt('N·m', 'M5×10 / 炭素鋼 / 12.9');
    for (const spec of ['M5×10 / 炭素鋼 / 12.9', 'M5×10、炭素鋼、強度区分12.9', 'M5×10 炭素鋼 12.9 のボルト', 'M5x10(炭素鋼/12.9)']) {
      expect(hasUnsupportedTorque(`${spec}を24 N·mで締めます。`, target, '目次')).toBe(false);
      expect(hasUnsupportedTorque(`${spec}を25 N·mで締めます。`, target, '目次')).toBe(true);
    }
    for (const torque of ['締付トルクは12.9です', '炭素鋼を12.9で締めます', '炭素鋼 12.9 N·mで締めます', 'M5×10 を 12.9 N·m で締めます', '炭素鋼 12.95 です']) {
      expect(hasUnsupportedTorque(`${torque}。`, target, '目次')).toBe(true);
    }
  });

  it('名前の大文字と小文字、小数の呼びの違いでは止めない', () => {
    expect(hasUnsupportedTorque('Bolt-3(test-0001)を24 N·mで締めます。', bolt(), '目次')).toBe(false);
    expect(hasUnsupportedTorque('Bolt-4を24 N·mで締めます。', bolt(), '目次')).toBe(true);
    expect(hasUnsupportedTorque('M2.6×8を24 N·mで締めます。', bolt(), '3 M2.6×8 24 N·m')).toBe(false);
  });

  it('正式値が kgf·cm のときも同じ単位で照合する', () => {
    expect(hasUnsupportedTorque('締付トルクは24 kgf・cmです。', bolt('kgf·cm'), '')).toBe(false);
    expect(hasUnsupportedTorque('締付トルクは24 N·mです。', bolt('kgf·cm'), '')).toBe(true);
  });
});
