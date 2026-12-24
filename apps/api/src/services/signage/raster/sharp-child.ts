import { readFileSync } from 'node:fs';
import { executeSharp, type SharpJob } from './sharp-executor.js';

// On Linux `resourceUsage().maxRSS` starts from the parent's size, so read this process's own peak.
function maxRssKiB(): number {
  try {
    const peak = /^VmHWM:\s+(\d+) kB/m.exec(readFileSync('/proc/self/status', 'utf8'));
    if (peak) return Number(peak[1]);
  } catch {
    // Not Linux.
  }
  return process.resourceUsage().maxRSS;
}

process.once('disconnect', () => process.exit(0));
process.on('message', async (request: { id: number; job: SharpJob } | 'stop') => {
  if (request === 'stop') {
    process.send!({ maxRSS: maxRssKiB() }, undefined, {}, () => process.exit(0));
    return;
  }
  const { id, job } = request;
  try {
    const buffer = await executeSharp(job);
    process.send!({ id, buffer });
  } catch (error) {
    process.send!({ id, error: String(error) });
  }
});
