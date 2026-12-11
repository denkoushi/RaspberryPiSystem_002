import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ deliver: vi.fn() }));
vi.mock('../system-notice.service.js', () => ({ deliverSystemNotice: mocks.deliver }));

import { evaluatePowerDispatcherNotices } from '../power-dispatcher-notice.js';

const now = new Date('2026-12-12T00:00:00Z');
let dir: string;

const put = async (relative: string, minutesAgo: number) => {
  const file = path.join(dir, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, '{}');
  const at = new Date(now.getTime() - minutesAgo * 60_000);
  await fs.utimes(file, at, at);
};
const states = () => Object.fromEntries(mocks.deliver.mock.calls.map(([notice]) => [notice.key, notice.state]));

beforeEach(async () => {
  vi.resetAllMocks();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'power-dispatcher-notice-'));
});
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe('Pi5 power dispatcher notice', () => {
  it('recovers both when the queue directory does not exist', async () => {
    await evaluatePowerDispatcherNotices(now, path.join(dir, 'missing'));
    expect(states()).toEqual({ 'pi5-power:stuck': 'recovered', 'pi5-power:failed': 'recovered' });
  });

  it('ignores requests still within the normal handling time and old history', async () => {
    await put('a.json', 14);
    await put('failed/old.json', 25 * 60);
    await put('processed/done.json', 60);
    await evaluatePowerDispatcherNotices(now, dir);
    expect(states()).toEqual({ 'pi5-power:stuck': 'recovered', 'pi5-power:failed': 'recovered' });
  });

  it('opens separate notices for stuck and recently failed requests without file names', async () => {
    await put('a.json', 16);
    await put('b.json', 20);
    await put('note.txt', 60);
    await put('failed/c.json.expired', 30);
    await evaluatePowerDispatcherNotices(now, dir);
    expect(states()).toEqual({ 'pi5-power:stuck': 'open', 'pi5-power:failed': 'open' });
    const bodies = mocks.deliver.mock.calls.map(([notice]) => notice.body);
    expect(bodies).toEqual([
      '端末の再起動・電源断の依頼が 2 件、15分以上処理されていません。',
      '端末の再起動・電源断の依頼が 1 件、失敗または期限切れになりました。',
    ]);
  });
});
