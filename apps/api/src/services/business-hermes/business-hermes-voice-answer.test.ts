import { describe, expect, it, vi } from 'vitest';

import { BusinessHermesVoiceAnswer, VOICE_UNCLEAR_ANSWER } from './business-hermes-voice-answer.js';
import { BusinessHermesGrindingAnswer } from './business-hermes-grinding-answer.js';

const LOOP = '一つ目の内容は、数値が分からないとき、数値が分からないとき、数値が分からないときは、数値が分からないときが分からないとき、数値が分からないとき出すべきをしていま';

function setup(type: 'grinding_schedule' | 'unclear' = 'grinding_schedule') {
  const router = { route: vi.fn().mockResolvedValue({ type, restatement: '言い直し', correctedQuestion: null }) };
  const grinding = { answer: vi.fn().mockResolvedValue({ message: '研削の予定です' }) };
  return { router, voice: new BusinessHermesVoiceAnswer({ router, grinding }) };
}

describe('BusinessHermesVoiceAnswer', () => {
  it('records grinding preparation status and answer duration on the routed measurement', async () => {
    const { router } = setup();
    const grinding = new BusinessHermesGrindingAnswer({ siteKeyForDevice: async () => '工場', readBoardItems: async () => [] });
    const voice = new BusinessHermesVoiceAnswer({ router, grinding });
    const measurement: Record<string, unknown> = {};
    const turn = await voice.route({ message: '今日の研削の予定は', voice: {}, history: [], measurement });
    await voice.directText(turn, 'device-1');
    expect(measurement.voiceRoute).toMatchObject({ prebuilt: 'miss', answerMs: expect.any(Number) });
  });

  it('asks the business LLM about a repetition loop and asks the speaker again when it is unclear', async () => {
    const { router, voice } = setup('unclear');
    const measurement: Record<string, unknown> = {};
    const turn = await voice.route({ message: LOOP, voice: {}, history: [], measurement });
    expect(router.route).toHaveBeenCalledWith(expect.objectContaining({ repetitionLoop: true }));
    expect(turn).toMatchObject({ direct: true, route: { type: 'unclear' }, diagnostic: { type: 'unclear', repetitionLoop: true } });
    expect(measurement.voiceRoute).toMatchObject({ repetitionLoop: true });
    expect(await voice.directText(turn, 'device-1')).toBe(VOICE_UNCLEAR_ANSWER);
  });

  it('keeps a listing question with repeated words on its own type', async () => {
    const router = { route: vi.fn().mockResolvedValue({ type: 'complex', restatement: '研削予定の比較', correctedQuestion: null }) };
    const voice = new BusinessHermesVoiceAnswer({ router, grinding: { answer: vi.fn() } });
    const message = '月曜の研削予定、火曜の研削予定、水曜の研削予定を比較して';
    expect(await voice.repetitionTurn({ message, history: [] })).toBeNull();
    expect((await voice.route({ message, voice: {}, history: [] })).direct).toBe(false);
  });

  it('does not ask the business LLM outside voice routing unless the text loops', async () => {
    const { router, voice } = setup('unclear');
    expect(await voice.repetitionTurn({ message: '今日の研削の予定は', history: [] })).toBeNull();
    expect(router.route).not.toHaveBeenCalled();
    expect(await voice.repetitionTurn({ message: LOOP, history: [] })).toMatchObject({ direct: true, route: { type: 'unclear' } });
  });

  it('asks the business LLM for normal speech', async () => {
    const { router, voice } = setup();
    const turn = await voice.route({ message: '今日の研削の予定は', voice: {}, history: [] });
    expect(router.route).toHaveBeenCalledOnce();
    expect(turn.diagnostic).not.toHaveProperty('repetitionLoop');
    expect(await voice.directText(turn, 'device-1')).toBe('研削の予定です');
  });

  it('answers speech the business LLM finds unclear without searching material', async () => {
    const { voice } = setup('unclear');
    const turn = await voice.route({ message: 'えっと、あの、その', voice: {}, history: [] });
    expect(turn.direct).toBe(true);
    expect(await voice.directText(turn, 'device-1')).toBe(VOICE_UNCLEAR_ANSWER);
  });
});
