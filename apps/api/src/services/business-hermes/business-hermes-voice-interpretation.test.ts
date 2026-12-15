import { describe, expect, it } from 'vitest';

import { interpretVoice } from './business-hermes-voice-interpretation.js';
import { BusinessHermesVoiceUnderstanding } from './business-hermes-voice-understanding.js';

describe('interpretVoice without a roster', () => {
  // 名簿や照会で実在を確かめられない語(実在しない部署など)を条件に、主題だけで即答しない(2026-12-15 の評価で見つかった)。
  it.each(['機械化の最近の不適合3件', '機械化の最近の不適合を教えて', '機械化の先週の不適合'])('does not answer %s with an unconfirmed condition', async message => {
    const decision = await interpretVoice({ message }, new BusinessHermesVoiceUnderstanding(undefined));
    expect(decision.best.type).toBe('complex');
    expect(decision.best.reading.conditions).toEqual({});
  });

  it('still answers a question whose words are all read', async () => {
    const decision = await interpretVoice({ message: '今日の研削の予定は' }, new BusinessHermesVoiceUnderstanding(undefined));
    expect(decision).toMatchObject({ status: 'decided', best: { type: 'grinding_schedule' } });
  });
});
