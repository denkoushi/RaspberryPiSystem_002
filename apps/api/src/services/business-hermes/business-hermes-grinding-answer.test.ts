import { describe, expect, it, vi } from 'vitest';

import { BusinessHermesGrindingAnswer, type GrindingBoardItemView } from './business-hermes-grinding-answer.js';

const item = (over: Partial<GrindingBoardItemView> & { fseiban: string }): GrindingBoardItemView => ({
  fhinmei: `部品${over.fseiban}`, fhincd: `CD${over.fseiban}`, effectiveResourceCd: 'G1', isCompleted: false, arrived: false, ...over
} as GrindingBoardItemView);

function build(items: GrindingBoardItemView[], siteKey: string | null = '工場') {
  const siteKeyForDevice = vi.fn().mockResolvedValue(siteKey);
  const readBoardItems = vi.fn().mockResolvedValue(items);
  return { answer: new BusinessHermesGrindingAnswer({ siteKeyForDevice, readBoardItems }), siteKeyForDevice, readBoardItems };
}

describe('BusinessHermesGrindingAnswer', () => {
  it('returns null without a device id or a site key and does not read the board', async () => {
    const noDevice = build([item({ fseiban: '1' })]);
    expect(await noDevice.answer.answer('grinding_schedule', undefined, '予定')).toBeNull();
    expect(noDevice.siteKeyForDevice).not.toHaveBeenCalled();
    const noSite = build([item({ fseiban: '1' })], null);
    expect(await noSite.answer.answer('grinding_schedule', 'device-a', '予定')).toBeNull();
    expect(noSite.readBoardItems).not.toHaveBeenCalled();
  });

  it('speaks the first open item per machine in board order and ignores completed items', async () => {
    const { answer, readBoardItems } = build([
      item({ fseiban: '1', effectiveResourceCd: 'G1', isCompleted: true }),
      item({ fseiban: '2', effectiveResourceCd: 'G1' }),
      item({ fseiban: '3', effectiveResourceCd: 'G2' }),
      item({ fseiban: '4', effectiveResourceCd: 'G1' })
    ]);
    const result = await answer.answer('grinding_schedule', 'device-a', '研削の今の予定。');
    expect(readBoardItems).toHaveBeenCalledWith('工場');
    expect(result).toEqual({
      message: '研削の今の予定ですね。研削の計画ボードで次に並んでいるのは、G1は部品2(製番2)、G2は部品3(製番3)です。未完了は全部で3件です。',
      itemCount: 3
    });
  });

  it('caps the spoken machines at 4 and reports the rest', async () => {
    const items = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6'].map((cd, index) => item({ fseiban: String(index), effectiveResourceCd: cd }));
    const result = await build(items).answer.answer('grinding_schedule', 'device-a', '予定');
    expect(result!.message).toContain('G4は部品3(製番3)、ほか2台です。');
    expect(result!.message).not.toContain('G5は');
    expect(result!.itemCount).toBe(6);
  });

  it('falls back to the part code when the name is blank', async () => {
    const result = await build([item({ fseiban: '9', fhinmei: ' ', fhincd: 'ABC' })]).answer.answer('grinding_schedule', 'device-a', '予定');
    expect(result!.message).toContain('G1はABC(製番9)');
  });

  it('lists arrived open items with at most 3 named', async () => {
    const items = [
      item({ fseiban: '1', arrived: true }), item({ fseiban: '2', arrived: false }), item({ fseiban: '3', arrived: true, isCompleted: true }),
      item({ fseiban: '4', arrived: true }), item({ fseiban: '5', arrived: true }), item({ fseiban: '6', arrived: true }), item({ fseiban: '7', arrived: true })
    ];
    const result = await build(items).answer.answer('grinding_arrived', 'device-a', '着いている部品');
    expect(result).toEqual({
      message: '着いている部品ですね。研削に着いている未完了の部品は5件です。計画ボードの順に、部品1(製番1)、部品4(製番4)、部品5(製番5)、ほか2件です。',
      itemCount: 5
    });
  });

  it('does not add a rest note when 3 or fewer arrived', async () => {
    const result = await build([item({ fseiban: '1', arrived: true })]).answer.answer('grinding_arrived', 'device-a', '着いている部品');
    expect(result!.message).toBe('着いている部品ですね。研削に着いている未完了の部品は1件です。計画ボードの順に、部品1(製番1)です。');
  });

  it('answers with an empty message when nothing matches', async () => {
    const arrived = await build([item({ fseiban: '1' })]).answer.answer('grinding_arrived', 'device-a', '着いている部品');
    expect(arrived).toEqual({ message: '着いている部品ですね。研削に着いていて未完了の部品はありません。', itemCount: 0 });
    const schedule = await build([item({ fseiban: '1', isCompleted: true })]).answer.answer('grinding_schedule', 'device-a', '予定');
    expect(schedule).toEqual({ message: '予定ですね。研削の計画ボードに未完了の部品はありません。', itemCount: 0 });
  });
});
