import { chmod, mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';

const uuid = z.string().uuid();
const context = 'grinding-chat';

function warn(utteranceId: string, stage: string, error: unknown) {
  logger.warn({ utteranceId, stage, code: (error as NodeJS.ErrnoException)?.code }, 'voice utterance storage failed');
}

export async function pruneVoiceAudio(dir: string) {
  const cutoff = Date.now() - 30 * 86_400_000;
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.wav') || !uuid.safeParse(entry.name.slice(0, -4)).success) continue;
    const path = join(dir, entry.name);
    try {
      files.push({ path, time: (await stat(path)).mtimeMs });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  files.sort((a, b) => b.time - a.time);
  for (const [index, file] of files.entries()) {
    if (index < 2000 && file.time >= cutoff) continue;
    await unlink(file.path).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

async function saveAudio(utteranceId: string, audio: Buffer, speechEnd: string | null) {
  const dir = process.env.VOICE_EVAL_STORAGE_DIR || '/app/storage/voice-eval';
  const audioPath = join(dir, utteranceId + '.wav');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  try {
    await writeFile(audioPath, audio, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return;
    throw error;
  }
  void pruneVoiceAudio(dir).catch(error => warn(utteranceId, 'retention', error));
  const data = { audioPath, audioBytes: audio.length, speechEnd, context };
  await prisma.voiceUtteranceRecord.upsert({
    where: { utteranceId }, create: { utteranceId, ...data }, update: data
  });
}

export function captureVoiceAudio(hint: string | undefined, id: unknown, audio: Buffer, speechEnd: unknown) {
  if (hint !== context) return;
  const parsed = uuid.safeParse(id);
  if (!parsed.success) return;
  const utteranceId = parsed.data;
  const rule = typeof speechEnd === 'string' && /^[a-z_]{1,32}$/.test(speechEnd) ? speechEnd : null;
  void saveAudio(utteranceId, audio, rule).catch(error => warn(utteranceId, 'audio', error));
  return (transcript: string) => {
    void prisma.voiceUtteranceRecord.upsert({
      where: { utteranceId }, create: { utteranceId, context, transcript }, update: { transcript }
    }).catch(error => warn(utteranceId, 'transcript', error));
  };
}
