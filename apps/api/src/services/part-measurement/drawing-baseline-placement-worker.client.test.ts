import { existsSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it, vi } from 'vitest';

import {
  BASE_MEMORY_MB,
  DrawingBaselinePlacementWorkerClient,
  MIN_RUNNING_AVAILABLE_MB,
  START_MARGIN_MB
} from './drawing-baseline-placement-worker.client.js';

const dir = mkdtempSync(path.join(tmpdir(), 'baseline-worker-'));
const script = path.join(dir, 'worker.py');
writeFileSync(script, `
import base64, json, os, signal, subprocess, sys, tempfile, time
request = json.loads(input())
mode = request['dimensionMap']['dimensions'][0]
assert base64.b64decode(request['imageBase64']) == b'synthetic'
def ask(text):
    print(json.dumps(dict(type='ask', system='rules', text=text, images=['eA=='])))
    return json.loads(input())['content']
if mode == 'ok':
    first = ask('start')
    second = ask(first)
    print(json.dumps(dict(type='result', proposals=[second], evidence=dict(pid=os.getpid()))))
elif mode == 'hang':
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(12)'],
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    ask(str(child.pid) + ' ' + tempfile.mkdtemp())
    time.sleep(12)
elif mode == 'error':
    print(json.dumps(dict(type='error', error='bad image')))
elif mode == 'bad':
    print('invalid')
elif mode == 'unknown':
    print(json.dumps(dict(type='other')))
elif mode == 'kill':
    os.kill(os.getpid(), signal.SIGKILL)
`);

afterAll(() => {
  unlinkSync(script);
  rmdirSync(dir);
});

// Fixed to null so that the real memory of a Linux runner does not affect the tests.
const client = new DrawingBaselinePlacementWorkerClient('python3', script, () => null);
const request = (mode: string) => ({
  image: Buffer.from('synthetic'),
  dimensionMap: { image: { width: 1, height: 1 }, dimensions: [mode] },
  ask: vi.fn(async ({ text }: { text: string }) => text + '!'),
  timeoutMs: 4000
});

describe('drawing baseline worker', () => {
  it('relays questions in order, waiting for a fresh process to exit each time', async () => {
    const input = request('ok');
    const result = await client.compute(input);
    expect(input.ask.mock.calls).toEqual([
      [{ system: 'rules', text: 'start', images: [Buffer.from('x')] }],
      [{ system: 'rules', text: 'start!', images: [Buffer.from('x')] }]
    ]);
    expect(result.proposals).toEqual(['start!!']);
    expect(() => process.kill((result.evidence as { pid: number }).pid, 0)).toThrow();
    expect((await client.compute(request('ok'))).evidence).not.toEqual(result.evidence);
  });

  it.each([
    ['error', 'worker'], ['exit', 'exit'], ['kill', 'exit'], ['bad', 'protocol'], ['unknown', 'protocol']
  ])('rejects %s', async (mode, code) => {
    await expect(client.compute(request(mode))).rejects.toMatchObject({ code });
  });

  it('does not start a drawing that needs more memory than is available, while a small one runs', async () => {
    const smallest = BASE_MEMORY_MB + START_MARGIN_MB;
    const large = { ...request('ok'), dimensionMap: { image: { width: 10000, height: 10000 }, dimensions: ['ok'] } };
    // A missing interpreter would fail with 'spawn' if the child were started.
    const missing = new DrawingBaselinePlacementWorkerClient(path.join(dir, 'missing'), script, () => smallest);
    await expect(missing.compute(large)).rejects.toMatchObject({ code: 'memory' });
    const full = new DrawingBaselinePlacementWorkerClient(path.join(dir, 'missing'), script, () => smallest - 1);
    await expect(full.compute(request('ok'))).rejects.toMatchObject({ code: 'memory-none' });
    const guarded = new DrawingBaselinePlacementWorkerClient('python3', script, () => smallest + 1);
    await expect(guarded.compute(request('ok'))).resolves.toMatchObject({ proposals: ['start!!'] });
  });

  it('stops a running worker when available memory drops', async () => {
    const readAvailableMb = vi.fn(() => MIN_RUNNING_AVAILABLE_MB - 1).mockReturnValueOnce(BASE_MEMORY_MB + START_MARGIN_MB + 1);
    const guarded = new DrawingBaselinePlacementWorkerClient('python3', script, readAvailableMb);
    await expect(guarded.compute(request('hang'))).rejects.toMatchObject({ code: 'memory-running' });
  });

  it('preserves ask exceptions', async () => {
    const input = request('ok');
    const error = new Error('paused');
    input.ask.mockRejectedValue(error);
    await expect(client.compute(input)).rejects.toBe(error);
  });

  it('rejects startup failure', async () => {
    const missing = new DrawingBaselinePlacementWorkerClient(path.join(dir, 'missing'), script, () => null);
    await expect(missing.compute(request('ok'))).rejects.toMatchObject({ code: 'spawn' });
  });

  it('aborts even during an unsettled ask', async () => {
    const controller = new AbortController();
    const ask = () => {
      controller.abort();
      return new Promise<string>(() => {});
    };
    await expect(client.compute({ ...request('ok'), ask, signal: controller.signal }))
      .rejects.toMatchObject({ code: 'aborted' });
  });

  it('kills a grandchild ignoring SIGTERM on timeout and removes temporary files', async () => {
    const input = request('hang');
    await expect(client.compute({ ...input, timeoutMs: 1500 })).rejects.toMatchObject({ code: 'timeout' });
    expect(input.ask).toHaveBeenCalledOnce();
    const [child, leftover] = input.ask.mock.calls[0]![0].text.split(' ');
    const pid = Number(child);
    expect(existsSync(leftover!)).toBe(false);
    await expect.poll(() => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (err) {
        return (err as NodeJS.ErrnoException).code !== 'ESRCH';
      }
    }).toBe(false);
  });
});
