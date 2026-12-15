import { chmod, mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import type { Prisma } from '@prisma/client';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { DAY_MS } from '../../lib/jst-date.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { SPEECH_CHAT_CONTEXT } from '../assembly/procedure-speech-hints.js';

const uuid = z.string().uuid();
// 研削アプリが録音を止めた規則(例: silero_short_wait)。ヘッダーの検査、保存、時刻の記録で同じ形を使う。
const speechRule = z.string().regex(/^[a-z_]{1,32}$/);
export function parseSpeechEnd(value: unknown): string | null {
  const parsed = speechRule.safeParse(value);
  return parsed.success ? parsed.data : null;
}
type RecordData = Partial<Omit<Prisma.VoiceUtteranceRecordCreateInput, 'utteranceId'>>;

// 録音・文字起こし・時刻は同じ行へ別々に届く。行が無い所へ同時に来て一意制約で負けた側は、1回だけ更新でやり直す。
async function upsertRecord(utteranceId: string, data: RecordData) {
  const run = () => prisma.voiceUtteranceRecord.upsert({
    where: { utteranceId }, create: { utteranceId, context: SPEECH_CHAT_CONTEXT, ...data }, update: data
  });
  try {
    await run();
  } catch (error) {
    if ((error as { code?: string }).code !== 'P2002') throw error;
    await run();
  }
}

export const voiceElapsedMs = z.number().int().min(0).max(600_000);
// 後から届く答えは chat の後、最長10分待つ(API の待ちの記録の寿命)。録音開始から数えるので、録音と文字起こしの分を足して15分まで受ける。
const voiceLateElapsedMs = z.number().int().min(0).max(900_000);
export const voiceMarks = z.object({
  recordStartAt: z.string().datetime({ offset: true }),
  lastVoiceMs: voiceElapsedMs.nullable(),
  recordStopMs: voiceElapsedMs.nullable(),
  transcribeSendMs: voiceElapsedMs.nullable(),
  transcribeDoneMs: voiceElapsedMs.nullable(),
  chatSendMs: voiceElapsedMs.nullable(),
  answerReceivedMs: voiceElapsedMs.nullable(),
  ttsStartMs: voiceElapsedMs.nullable(),
  // 「調べます」の後から届いた答え(pendingAnswerId)を受け取った時刻と、その読み上げを始めた時刻。古い端末は送らない。
  lateAnswerReceivedMs: voiceLateElapsedMs.nullable().optional(),
  lateTtsStartMs: voiceLateElapsedMs.nullable().optional(),
  endReason: z.string().regex(/^[A-Z_]{1,32}$/),
  endRule: speechRule.nullable(),
  outcome: z.enum(['spoken', 'not_spoken', 'error', 'cancelled'])
}).strict();

export async function saveVoiceMarks(utteranceId: string, marks: z.infer<typeof voiceMarks>, consultationId?: string) {
  const data = consultationId === undefined ? { marks } : { consultationId, marks };
  try {
    await upsertRecord(utteranceId, data);
  } catch (error) {
    warn(utteranceId, 'marks', error);
  }
}

export async function postVoiceMarks(request: FastifyRequest, reply: FastifyReply) {
  const { utteranceId } = z.object({ utteranceId: uuid }).parse(request.params);
  const { marks } = z.object({ marks: voiceMarks }).strict().parse(request.body);
  logger.info({ kind: 'voice-timing', utteranceId, marks }, 'Grinding voice timing');
  await saveVoiceMarks(utteranceId, marks);
  return reply.code(204).send();
}

function warn(utteranceId: string, stage: string, error: unknown) {
  logger.warn({ utteranceId, stage, code: (error as NodeJS.ErrnoException)?.code }, 'voice utterance storage failed');
}

export async function pruneVoiceAudio(dir: string) {
  const cutoff = Date.now() - 30 * DAY_MS;
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const stem = entry.name.replace(/\.(wav|webm)$/, '');
    if (!entry.isFile() || stem === entry.name || !uuid.safeParse(stem).success) continue;
    const path = join(dir, entry.name);
    try {
      files.push({ path, time: (await stat(path)).mtimeMs });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  files.sort((a, b) => b.time - a.time);
  const removed: string[] = [];
  for (const [index, file] of files.entries()) {
    if (index < 2000 && file.time >= cutoff) continue;
    await unlink(file.path).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    removed.push(file.path);
  }
  // 件数の上限で消した録音は、行に残る場所も外す(30日より新しい行が無いファイルを指さないように)。
  if (removed.length) {
    await prisma.voiceUtteranceRecord.updateMany({
      where: { audioPath: { in: removed } }, data: { audioPath: null, audioBytes: null }
    });
  }
  await prisma.voiceUtteranceRecord.deleteMany({ where: { createdAt: { lt: new Date(cutoff) } } });
}

async function saveAudio(utteranceId: string, audio: Buffer, speechEnd: string | null, contentType: string) {
  const dir = resolve(process.env.VOICE_EVAL_STORAGE_DIR || '/app/storage/voice-eval');
  // 研削アプリは Opus(WebM)で送る。古いアプリと Opus の無い端末は WAV のまま。
  const audioPath = resolve(dir, basename(utteranceId) + (contentType === 'audio/webm' ? '.webm' : '.wav'));
  // utteranceId は UUID と確かめ済みだが、保存先がこのフォルダの直下から出ないことをここでも確かめる。
  if (!audioPath.startsWith(dir + sep)) throw new Error('voice audio path escapes the storage directory');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  try {
    await writeFile(audioPath, audio, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return;
    throw error;
  }
  void pruneVoiceAudio(dir).catch(error => warn(utteranceId, 'retention', error));
  await upsertRecord(utteranceId, { audioPath, audioBytes: audio.length, speechEnd });
}

export function captureVoiceAudio(hint: string | undefined, id: unknown, audio: Buffer, speechEnd: unknown, contentType: string) {
  if (hint !== SPEECH_CHAT_CONTEXT) return;
  const parsed = uuid.safeParse(id);
  if (!parsed.success) return;
  const utteranceId = parsed.data;
  void saveAudio(utteranceId, audio, parseSpeechEnd(speechEnd), contentType).catch(error => warn(utteranceId, 'audio', error));
  return (transcript: string, heardTranscript?: string) => {
    void upsertRecord(utteranceId, { transcript, heardTranscript: heardTranscript ?? null }).catch(error => warn(utteranceId, 'transcript', error));
  };
}
