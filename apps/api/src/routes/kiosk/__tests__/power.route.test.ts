import { createHash } from 'crypto';
import { mkdtemp, readFile, readdir, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';

import Fastify from 'fastify';
import { afterEach, expect, it } from 'vitest';

import { registerKioskPowerRoute } from '../power.js';

let dir: string | undefined;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

it('queues the digest of the client key instead of the key', async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'power-route-'));
  const app = Fastify();
  await registerKioskPowerRoute(app, {
    requireClientDevice: async () => ({ clientKey: 'terminal-key', clientDevice: { id: 'device-1' } }),
    checkPowerRateLimit: async () => true,
    powerActionsDir: dir
  });
  const response = await app.inject({ method: 'POST', url: '/kiosk/power', payload: { action: 'reboot' } });
  await app.close();
  expect(response.statusCode).toBe(200);
  const [name] = await readdir(dir);
  const text = await readFile(path.join(dir, name), 'utf8');
  expect(text).not.toContain('terminal-key');
  expect(JSON.parse(text)).toMatchObject({
    action: 'reboot',
    clientDeviceId: 'device-1',
    clientKeySha256: createHash('sha256').update('terminal-key').digest('hex')
  });
});
