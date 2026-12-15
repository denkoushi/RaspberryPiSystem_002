import { describe, expect, it } from 'vitest';

import { confirmVoiceChoice, interpretVoice } from './business-hermes-voice-interpretation.js';
import { BusinessHermesVoiceUnderstanding } from './business-hermes-voice-understanding.js';

describe('interpretVoice without a roster', () => {
  // 名簿や照会で実在を確かめられない語(実在しない部署など)を条件に、主題だけで即答しない(2026-12-15 の評価で見つかった)。
  it.each(['機械化の最近の不適合3件', '機械化の最近の不適合を教えて', '機械化の先週の不適合'])('does not answer %s with an unconfirmed condition', async message => {
    const decision = await interpretVoice({ message }, new BusinessHermesVoiceUnderstanding(undefined));
    expect(decision).toMatchObject({ status: 'clarify', best: { type: 'nonconformity' },
      choice: { prompt: '『機械化』はどれのことですか。', options: [] } });
  });

  it('still answers a question whose words are all read', async () => {
    const decision = await interpretVoice({ message: '今日の研削の予定は' }, new BusinessHermesVoiceUnderstanding(undefined));
    expect(decision).toMatchObject({ status: 'decided', best: { type: 'grinding_schedule' } });
  });

  it.each(['検査の担当は誰', '来週の研削の負荷はどれくらい', '研削の段取り替えは何回ある',
    '不適合の担当は誰', '不適合の実績を集計して'])('does not treat the topic of %s as a roster value', async message => {
    const decision = await interpretVoice({ message }, new BusinessHermesVoiceUnderstanding());
    expect(decision.status).not.toBe('clarify');
  });
});

function readerWithDepartments(...values: string[]) {
  return new BusinessHermesVoiceUnderstanding({
    businessHermesConsultationMessage: { findMany: async () => [] },
    $queryRaw: async ({ sql }: { sql: string }) => sql.includes('SELECT DISTINCT "originDepartmentName"')
      ? values.map(value => ({ value })) : []
  } as never);
}

describe('voice condition verification', () => {
  it('limits aggregate suggestions to the fields of the requested records', async () => {
    const name = '三島工場生産管理課';
    const reader = readerWithDepartments(name);
    const records = await interpretVoice({ message: '生産管理の不適合を集計して' }, reader);
    expect(records.choice).toMatchObject({ field: 'originDepartmentName', options: [name] });
    const instructions = await interpretVoice({ message: '生産管理の作業要領を集計して' }, reader);
    expect(instructions.choice).toMatchObject({ prompt: '『生産管理』はどれのことですか。', options: [] });
  });

  it.each(['研削の山田工業の最近の不適合3件', '研削の山田工業の不適合を集計して'])('keeps every condition in %s', async message => {
    const result = await interpretVoice({ message }, readerWithDepartments('研削'));
    expect(result).toMatchObject({ status: 'clarify', best: { reading: { conditions: { originDepartmentName: '研削' } } },
      choice: { prompt: '『山田工業』はどれのことですか。', options: [] } });
  });

  it('does not drop an unknown word through a shorter alternative', async () => {
    const result = await interpretVoice({ message: '山田工業の最近の不適合3件',
      speechAlternatives: [{ text: '最近の不適合3件', replacements: [] }] }, readerWithDepartments());
    expect(result.choice?.prompt).toContain('山田工業');
  });

  it('offers a partial match and rechecks it on confirmation', async () => {
    const message = '生産管理の最近の不適合3件';
    const name = '三島工場生産管理課';
    const reader = readerWithDepartments(name);
    const { choice } = await interpretVoice({ message }, reader);
    expect(choice).toMatchObject({ field: 'originDepartmentName', prompt: '『生産管理』はどれのことですか。', options: [name] });
    const pending = { ...choice!, original: message, confirmed: [], repeated: false };
    expect(await confirmVoiceChoice(pending, name, reader)).toMatchObject({
      status: 'decided', confirmed: true, best: { reading: { conditions: { originDepartmentName: name, period: '最近', limit: 3 } } }
    });
    expect(await confirmVoiceChoice(pending, name, readerWithDepartments())).toMatchObject({ status: 'clarify' });
  });

  it('offers an Employee section even without a matching record', async () => {
    const section = '第二製造部組立班';
    const reader = new BusinessHermesVoiceUnderstanding({
      $queryRaw: async () => [], employee: { findMany: async () => [{ section, department: '第二製造部' }] }
    } as never);
    const message = '組立班の最近の不適合3件';
    const { choice } = await interpretVoice({ message }, reader);
    expect(choice).toMatchObject({ prompt: '『組立班』はどれのことですか。', options: [section] });
    const pending = { ...choice!, original: message, confirmed: [], repeated: false };
    expect(await confirmVoiceChoice(pending, section, reader)).toMatchObject({
      status: 'decided', best: { reading: { conditions: { originDepartmentName: section } } }
    });
  });

  it('reports the failed lookup before asking about an unread word', async () => {
    const reader = new BusinessHermesVoiceUnderstanding({ $queryRaw: async () => { throw new Error('offline'); } } as never);
    const { choice } = await interpretVoice({ message: '山田工業の最近の不適合3件' }, reader);
    expect(choice).toMatchObject({ prompt: '条件を確認できませんでした。もう一度言ってください。', options: [] });
  });

  it.each(['去年', '先々週', '一昨年', '先 々 週', '一 昨 年'])('preserves %s for the record planner', async period => {
    const message = period + 'の不適合';
    expect(await interpretVoice({ message }, new BusinessHermesVoiceUnderstanding())).toMatchObject({
      status: 'decided', best: { question: message, type: 'nonconformity' }
    });
  });
});
