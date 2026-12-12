import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ deliver: vi.fn(), warn: vi.fn(), alert: vi.fn() }));
vi.mock('../../../lib/prisma.js', () => ({ prisma: { alert: { findFirst: mocks.alert } } }));
vi.mock('../../../lib/logger.js', () => ({ logger: { warn: mocks.warn } }));
vi.mock('../system-notice.service.js', () => ({ deliverSystemNotice: mocks.deliver }));

import { evaluatePi5BackupNotices } from '../pi5-backup-notice.js';

const now = new Date('2026-12-10T00:00:00Z');
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3600_000).toISOString();
const drive = 'backup-status-google-drive-dr.json';
const oracle = 'backup-status-oracle-dr-copy.json';
let dir: string;

const write = (file: string, content: unknown) => fs.writeFile(path.join(dir, file), typeof content === 'string' ? content : JSON.stringify(content));

beforeEach(async () => {
  vi.resetAllMocks();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pi5-backup-notice-'));
});
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe('Pi5 backup notice', () => {
  it('opens for a backup that never succeeded while its failures keep coming, and stays quiet without failures', async () => {
    mocks.alert.mockImplementation(async ({ where }: { where: { type: string; timestamp: { gt: Date } } }) => {
      expect(where.timestamp.gt).toEqual(new Date(now.getTime() - 36 * 3600_000));
      return where.type === 'storage-backup-google-drive-dr-failed' ? { id: 'a1' } : null;
    });
    await evaluatePi5BackupNotices(now, dir);
    expect(mocks.deliver.mock.calls.map(([notice]) => [notice.key, notice.state, notice.body])).toEqual([
      ['pi5-backup:google-drive:stale', 'open', '夜間のバックアップが一度も成功していません。']
    ]);
  });

  it('does nothing when no status file exists', async () => {
    await evaluatePi5BackupNotices(now, dir);
    expect(mocks.deliver).not.toHaveBeenCalled();
  });

  it('recovers when the last success is fresh', async () => {
    await write(drive, { contractVersion: 1, lastSuccessAt: hoursAgo(30) });
    await evaluatePi5BackupNotices(now, dir);
    expect(mocks.deliver).toHaveBeenCalledExactlyOnceWith({
      key: 'pi5-backup:google-drive:stale', title: 'Pi5 バックアップ', body: '夜間のバックアップが36時間以上成功していません。', state: 'recovered',
    }, now);
  });

  it('opens when the last success is stale', async () => {
    await write(drive, { contractVersion: 1, lastSuccessAt: hoursAgo(37) });
    await evaluatePi5BackupNotices(now, dir);
    expect(mocks.deliver).toHaveBeenCalledExactlyOnceWith({
      key: 'pi5-backup:google-drive:stale', title: 'Pi5 バックアップ', body: '夜間のバックアップが36時間以上成功していません。', state: 'open',
    }, now);
  });

  it.each(['{broken', JSON.stringify({ contractVersion: 2, lastSuccessAt: '2026-12-09T00:00:00Z' }), JSON.stringify({ contractVersion: 1, lastSuccessAt: 'yesterday' })])(
    'does nothing for malformed status %s', async (content) => {
      await write(drive, content);
      await evaluatePi5BackupNotices(now, dir);
      expect(mocks.deliver).not.toHaveBeenCalled();
    });

  it('evaluates each source independently', async () => {
    await write(oracle, { contractVersion: 1, lastSuccessAt: hoursAgo(40) });
    await evaluatePi5BackupNotices(now, dir);
    expect(mocks.deliver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ key: 'pi5-backup:oracle:stale', state: 'open' }), now);
  });

  it('seeds a missing verification status file without notifying', async () => {
    await evaluatePi5BackupNotices(now, dir);
    const seeded = JSON.parse(await fs.readFile(path.join(dir, 'backup-status-verify-monthly.json'), 'utf8'));
    expect(seeded).toEqual({ contractVersion: 1, lastSuccessAt: now.toISOString() });
    await expect(fs.access(path.join(dir, 'backup-status-verify-quarterly.json'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(dir, drive))).rejects.toThrow();
    expect(mocks.deliver).not.toHaveBeenCalled();
  });

  it('opens the monthly verification notice after 40 days', async () => {
    await write('backup-status-verify-monthly.json', { contractVersion: 1, lastSuccessAt: hoursAgo(40 * 24) });
    await write('backup-status-verify-quarterly.json', { contractVersion: 1, lastSuccessAt: hoursAgo(99 * 24) });
    await evaluatePi5BackupNotices(now, dir);
    expect(mocks.deliver).toHaveBeenCalledWith({
      key: 'pi5-backup:verify-monthly:stale', title: 'Pi5 バックアップの検証', body: '月次のバックアップ検証が40日以上成功していません。', state: 'open',
    }, now);
    expect(mocks.deliver).toHaveBeenCalledWith(expect.objectContaining({ key: 'pi5-backup:verify-quarterly:stale', state: 'recovered' }), now);
  });

  it('does not overwrite an existing verification status file', async () => {
    const old = { contractVersion: 1, lastSuccessAt: hoursAgo(50 * 24) };
    await write('backup-status-verify-monthly.json', old);
    await evaluatePi5BackupNotices(now, dir);
    expect(JSON.parse(await fs.readFile(path.join(dir, 'backup-status-verify-monthly.json'), 'utf8'))).toEqual(old);
    expect(mocks.deliver).toHaveBeenCalledWith(expect.objectContaining({ key: 'pi5-backup:verify-monthly:stale', state: 'open' }), now);
  });
});
