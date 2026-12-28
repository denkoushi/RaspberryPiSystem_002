import { afterEach, expect, it, vi } from 'vitest';

import { api } from '../http';

import {
  createSelfInspectionEntry, createSelfInspectionInspectorEntry, saveSelfInspectionInspectorJudgements,
  updateSelfInspectionEntry, updateSelfInspectionInspectorEntry, upsertSelfInspectionDraftEntry
} from './part-measurement';

afterEach(() => vi.restoreAllMocks());

it('測定値の保存は、返事が来なければ10秒で打ち切る', async () => {
  const reply = { data: { entry: { id: 'entry1' } } };
  const post = vi.spyOn(api, 'post').mockResolvedValue(reply);
  const patch = vi.spyOn(api, 'patch').mockResolvedValue(reply);
  const body = { entryIndex: 0, measurementActorAuthenticationId: 'actor', values: [] };
  await createSelfInspectionEntry('session', body);
  await upsertSelfInspectionDraftEntry('session', body);
  await updateSelfInspectionEntry('session', 'entry1', { ...body, ifUnmodifiedSince: '2026-12-28T00:00:00.000Z' });
  expect([...post.mock.calls, ...patch.mock.calls].map(([, , config]) => config?.timeout)).toEqual([10_000, 10_000, 10_000]);
});

it('検査員の保存は、送り直しを見分けられないので30秒まで待つ', async () => {
  const reply = { data: { entry: { id: 'entry1' } } };
  const post = vi.spyOn(api, 'post').mockResolvedValue(reply);
  const patch = vi.spyOn(api, 'patch').mockResolvedValue(reply);
  const body = { entryIndex: 0, measurementActorAuthenticationId: 'actor', values: [] };
  await createSelfInspectionInspectorEntry('session', body);
  await updateSelfInspectionInspectorEntry('session', 'entry1', { ...body, ifUnmodifiedSince: '2026-12-28T00:00:00.000Z' });
  await saveSelfInspectionInspectorJudgements('session', 'entry1', { measurementActorAuthenticationId: 'actor', judgements: [] });
  expect([...post.mock.calls, ...patch.mock.calls].map(([, , config]) => config?.timeout)).toEqual([30_000, 30_000, 30_000]);
});
