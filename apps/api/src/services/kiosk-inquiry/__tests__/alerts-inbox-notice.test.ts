import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ deliver: vi.fn(), warn: vi.fn() }));
vi.mock('../../../lib/logger.js', () => ({ logger: { warn: mocks.warn } }));
vi.mock('../system-notice.service.js', () => ({ deliverSystemNotice: mocks.deliver }));

import { ALERTS_INBOX_UNPARSEABLE_KEY, evaluateAlertsInboxNotice } from '../alerts-inbox-notice.js';

const now = new Date('2026-12-11T00:00:00Z');
let dir: string;

const write = async (name: string, content: string, minutesAgo = 60) => {
  const file = path.join(dir, name);
  await fs.writeFile(file, content);
  const time = new Date(now.getTime() - minutesAgo * 60_000);
  await fs.utimes(file, time, time);
};
const delivered = () => mocks.deliver.mock.calls.map(([notice]) => notice);

beforeEach(async () => {
  vi.resetAllMocks();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'alerts-inbox-notice-'));
});
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe('alerts inbox notice', () => {
  it('does nothing when the inbox does not exist', async () => {
    await evaluateAlertsInboxNotice(now, path.join(dir, 'missing'));
    expect(mocks.deliver).not.toHaveBeenCalled();
  });

  it('recovers when every settled file parses', async () => {
    await write('alert-1.json', '{"id":"1"}');
    await evaluateAlertsInboxNotice(now, dir);
    expect(delivered()).toEqual([expect.objectContaining({ key: ALERTS_INBOX_UNPARSEABLE_KEY, state: 'recovered' })]);
  });

  it('opens with the count of settled unparseable files', async () => {
    await write('alert-1.json', '{broken');
    await write('alert-2.json', '{"id":');
    await write('alert-3.json', '{"id":"3"}');
    await evaluateAlertsInboxNotice(now, dir);
    expect(delivered()).toEqual([{
      key: ALERTS_INBOX_UNPARSEABLE_KEY, title: '通知の受付箱',
      body: '読めない通知ファイルが 2 件あり、その通知は届いていません。', state: 'open',
    }]);
  });

  it('ignores empty files, files still being written and other names', async () => {
    await write('alert-1.json', '');
    await write('alert-2.json', '{broken', 5);
    await write('backup-status.json', '{broken');
    await write('alert-3.json.1', '{broken');
    await evaluateAlertsInboxNotice(now, dir);
    expect(delivered()).toEqual([expect.objectContaining({ state: 'recovered' })]);
  });

  it('ignores links, as the inbox cleanup does', async () => {
    await write('broken-target.txt', '{broken');
    await fs.symlink(path.join(dir, 'broken-target.txt'), path.join(dir, 'alert-1.json'));
    await evaluateAlertsInboxNotice(now, dir);
    expect(delivered()).toEqual([expect.objectContaining({ state: 'recovered' })]);
  });

  it('reads the inbox the ingestor uses when no directory is given', async () => {
    await write('alert-1.json', '{broken');
    const previous = process.env.ALERTS_DIR;
    process.env.ALERTS_DIR = dir;
    try {
      await evaluateAlertsInboxNotice(now);
    } finally {
      if (previous === undefined) delete process.env.ALERTS_DIR; else process.env.ALERTS_DIR = previous;
    }
    expect(delivered()).toEqual([expect.objectContaining({ state: 'open' })]);
  });

  it('recovers once the broken file is fixed or removed, even after earlier runs', async () => {
    await write('alert-1.json', '{broken');
    await evaluateAlertsInboxNotice(now, dir);
    await write('alert-1.json', '{"id":"1"}', 30);
    await evaluateAlertsInboxNotice(now, dir);
    await write('alert-2.json', '{broken');
    await evaluateAlertsInboxNotice(now, dir);
    await fs.rm(path.join(dir, 'alert-2.json'));
    await evaluateAlertsInboxNotice(now, dir);
    expect(delivered().map((notice) => notice.state)).toEqual(['open', 'recovered', 'open', 'recovered']);
  });

  it('logs and does not throw when delivery fails', async () => {
    mocks.deliver.mockRejectedValueOnce(new Error('db down'));
    await write('alert-1.json', '{broken');
    await expect(evaluateAlertsInboxNotice(now, dir)).resolves.toBeUndefined();
    expect(mocks.warn).toHaveBeenCalledOnce();
  });
});
