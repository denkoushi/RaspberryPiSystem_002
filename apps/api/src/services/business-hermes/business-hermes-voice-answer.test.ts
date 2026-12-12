import { describe, expect, it, vi } from 'vitest';

import { BusinessHermesVoiceAnswer, VOICE_UNCLEAR_ANSWER } from './business-hermes-voice-answer.js';

const LOOP = '一つ目の内容は、数値が分からないとき、数値が分からないとき、数値が分からないときは、数値が分からないときが分からないとき、数値が分からないとき出すべきをしていま';

function setup(type: 'grinding_schedule' | 'unclear' = 'grinding_schedule') {
  const router = { route: vi.fn().mockResolvedValue({ type, restatement: '言い直し', correctedQuestion: null }) };
  const grinding = { answer: vi.fn().mockResolvedValue({ message: '研削の予定です' }) };
  return { router, voice: new BusinessHermesVoiceAnswer({ router, grinding }) };
}

describe('BusinessHermesVoiceAnswer', () => {
  it('answers a Whisper repetition loop at once without asking the business LLM', async () => {
    const { router, voice } = setup();
    const measurement: Record<string, unknown> = {};
    const turn = await voice.route({ message: LOOP, voice: {}, history: [], measurement });
    expect(router.route).not.toHaveBeenCalled();
    expect(turn).toMatchObject({ direct: true, route: { type: 'unclear' }, diagnostic: { type: 'unclear', repetitionLoop: true } });
    expect(measurement.voiceRoute).toMatchObject({ repetitionLoop: true });
    expect(await voice.directText(turn, 'device-1')).toBe(VOICE_UNCLEAR_ANSWER);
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
