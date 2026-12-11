import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { writeBackupVerifySuccess } from '../backup-verify-status.js';

let dir: string;

beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'backup-verify-status-')); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe('writeBackupVerifySuccess', () => {
  it('writes the last success time for the mode and leaves no temporary file', async () => {
    const now = new Date('2026-12-06T03:40:00Z');
    await writeBackupVerifySuccess('quarterly', now, dir);
    expect(JSON.parse(await fs.readFile(path.join(dir, 'backup-status-verify-quarterly.json'), 'utf8')))
      .toEqual({ contractVersion: 1, lastSuccessAt: now.toISOString() });
    expect(await fs.readdir(dir)).toEqual(['backup-status-verify-quarterly.json']);
  });

  it('ignores an unknown mode', async () => {
    await writeBackupVerifySuccess('weekly' as never, new Date(), dir);
    expect(await fs.readdir(dir)).toEqual([]);
  });
});
