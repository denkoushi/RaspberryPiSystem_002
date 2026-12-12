import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ deliver: vi.fn(), close: vi.fn(), warn: vi.fn() }));
vi.mock('../../../lib/logger.js', () => ({ logger: { warn: mocks.warn } }));
vi.mock('../system-notice.service.js', () => ({ deliverSystemNotice: mocks.deliver }));
vi.mock('../../../lib/prisma.js', () => ({ prisma: { kioskInquiryThread: { updateMany: mocks.close } } }));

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
const delivered = () => mocks.deliver.mock.calls.map(([notice]) => ({ key: notice.key, state: notice.state, body: notice.body, repeatMs: notice.repeatMs }));
// The fixed test clock cannot set ctime, so these cases judge failed/ by mtime; the real clock case below uses the default.
const mtimeOnly = (stat: { mtimeMs: number }) => stat.mtimeMs;
const closed = () => mocks.close.mock.calls.map(([args]) => args);
const closeAt = (at: Date) => ({ where: { kind: 'SYSTEM_NOTICE', noticeKey: 'pi5-power:queue', noticeResolvedAt: null }, data: { noticeResolvedAt: at } });

beforeEach(async () => {
  vi.resetAllMocks();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'power-dispatcher-notice-'));
});
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe('Pi5 power dispatcher notice', () => {
  it('keeps the current state and warns when the queue directory does not exist', async () => {
    await evaluatePowerDispatcherNotices(now, path.join(dir, 'missing'));
    expect(delivered()).toEqual([]);
    expect(closed()).toEqual([]);
    expect(mocks.warn).toHaveBeenCalledTimes(1);
  });

  it('ignores requests still within the normal handling time and failures older than an hour', async () => {
    await put('a.json', 14);
    await put('failed/old.json', 61);
    await put('processed/done.json', 60);
    await evaluatePowerDispatcherNotices(now, dir, mtimeOnly);
    expect(delivered()).toEqual([]);
    expect(closed()).toEqual([closeAt(now)]);
  });

  it('opens one notice for stuck and recently failed requests without file names', async () => {
    await put('a.json', 16);
    await put('b.json', 20);
    await put('note.txt', 60);
    await put('failed/c.json.expired', 30);
    await evaluatePowerDispatcherNotices(now, dir, mtimeOnly);
    expect(delivered()).toEqual([{ key: 'pi5-power:queue', state: 'open', repeatMs: 60 * 60 * 1000,
      body: '端末の再起動・電源断の依頼が 2 件、15分以上処理されていません。\n直近1時間に 1 件が失敗または期限切れになりました。' }]);
    expect(closed()).toEqual([]);
  });

  it('opens for a recent failure alone and closes it silently once it is older than an hour', async () => {
    await put('failed/c.json', 59);
    await evaluatePowerDispatcherNotices(now, dir, mtimeOnly);
    const later = new Date(now.getTime() + 2 * 60_000);
    await evaluatePowerDispatcherNotices(later, dir, mtimeOnly);
    expect(delivered()).toEqual([
      { key: 'pi5-power:queue', state: 'open', repeatMs: 60 * 60 * 1000, body: '直近1時間に 1 件が失敗または期限切れになりました。' },
    ]);
    expect(closed()).toEqual([closeAt(later)]);
  });
  it('counts a request moved to failed/ just now even when it was created long before', async () => {
    const realNow = new Date();
    const file = path.join(dir, 'failed', 'old-request.json.expired');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '{}');
    const created = new Date(realNow.getTime() - 70 * 60_000);
    await fs.utimes(file, created, created);
    await evaluatePowerDispatcherNotices(new Date(realNow.getTime() + 1000), dir);
    expect(delivered().map(({ state, body }) => [state, body])).toEqual([['open', '直近1時間に 1 件が失敗または期限切れになりました。']]);
  });
});
