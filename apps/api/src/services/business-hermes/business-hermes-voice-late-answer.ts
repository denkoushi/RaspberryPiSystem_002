import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';
import { assertConsultationWritable, type BusinessHermesConsultationCaller } from './business-hermes-consultation-owner.js';
import type { BusinessHermesConsultationChatResponse as ChatResponse, BusinessHermesConsultationDetail } from './business-hermes-consultation.service.js';
import type { VoiceMeasurement } from './business-hermes-voice-answer.js';

const lifetimeMs = 10 * 60_000;
export const MAX_VOICE_LATE_WAIT_MS = 25_000;
type Answer = { status: 'failed'; message: string } | (Pick<ChatResponse,
  'needsClarification' | 'clarificationMessage' | 'confirmation' | 'recordIds' | 'recordView' | 'guide' |
  'evidence' | 'evidenceVisible' | 'evidenceVisibleIds'> & { status: 'ready'; message: string });
const failed: Answer = { status: 'failed', message: '答えを用意できませんでした。もう一度聞いてください。' };
type Entry = {
  consultationId: string;
  expiresAt: number;
  answer?: Answer;
  waiters: Set<() => void>;
};

function notify(entry: Entry) {
  for (const resume of entry.waiters) resume();
}

// Keep only the answer and its display fields, never the full consultation or the inference promise.
export class VoiceLateAnswers {
  private readonly entries = new Map<string, Entry>();

  get size() { return this.entries.size; }

  create(consultationId: string) {
    const id = randomUUID();
    const entry: Entry = { consultationId, expiresAt: Date.now() + lifetimeMs, waiters: new Set() };
    this.entries.set(id, entry);
    setTimeout(() => {
      this.entries.delete(id);
      notify(entry);
    }, lifetimeMs).unref();
    return id;
  }

  finish(id: string, result?: ChatResponse) {
    const entry = this.entries.get(id);
    if (!entry) return;
    const message = result?.message ?? result?.clarificationMessage;
    if (result?.status === 'ready' && message) {
      const { needsClarification, clarificationMessage, confirmation, recordIds, recordView, guide,
        evidence, evidenceVisible, evidenceVisibleIds } = result;
      entry.answer = { status: 'ready', message, needsClarification, clarificationMessage, confirmation,
        recordIds, recordView, guide, evidence, evidenceVisible, evidenceVisibleIds };
    } else entry.answer = failed;
    notify(entry);
  }

  async wait(db: PrismaClient, consultationId: string, id: string, caller: BusinessHermesConsultationCaller,
    waitMs: number, signal?: AbortSignal): Promise<Answer | null | undefined> {
    try {
      if (!await assertConsultationWritable(db, consultationId, caller)) return undefined;
    } catch (error) {
      if (error instanceof ApiError && error.code === 'BUSINESS_HERMES_CONSULTATION_NOT_OWNER') return undefined;
      throw error;
    }
    const entry = this.entries.get(id);
    if (!entry || entry.consultationId !== consultationId || Date.now() >= entry.expiresAt) return undefined;
    // Compare, not Math.min: a guarded value is what static analysis accepts as bounded.
    let boundedWaitMs = 0;
    if (waitMs > 0 && waitMs <= MAX_VOICE_LATE_WAIT_MS) boundedWaitMs = waitMs;
    else if (waitMs > MAX_VOICE_LATE_WAIT_MS) boundedWaitMs = MAX_VOICE_LATE_WAIT_MS;
    if (!entry.answer && boundedWaitMs > 0 && !signal?.aborted) {
      await new Promise<void>(resolve => {
        const resume = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', resume);
          entry.waiters.delete(resume);
          resolve();
        };
        const timer = setTimeout(resume, boundedWaitMs);
        entry.waiters.add(resume);
        signal?.addEventListener('abort', resume, { once: true });
      });
    }
    if (!this.entries.has(id) || Date.now() >= entry.expiresAt) return undefined;
    return entry.answer ?? null;
  }
}

// Only the HTTP reply races the acknowledgement. The consultation stays busy
// until the original run has saved its answer and measurement or handled abort.
export class VoiceLateTurn {
  private id?: string;
  private acknowledge!: (response: ChatResponse) => void;
  private readonly acknowledgement = new Promise<ChatResponse>(resolve => { this.acknowledge = resolve; });
  inferring = false;
  get pending() { return Boolean(this.id); }

  constructor(private readonly answers: VoiceLateAnswers) {}

  response(run: Promise<ChatResponse>) {
    const completed = run.then(result => {
      if (this.id) this.answers.finish(this.id, result);
      return result;
    }, error => {
      if (this.id) this.answers.finish(this.id);
      throw error;
    });
    return Promise.race([this.acknowledgement, completed]);
  }

  async infer<T>(consultation: BusinessHermesConsultationDetail, question: string,
    measurement: VoiceMeasurement | undefined, signal: AbortSignal, respond: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    this.id = this.answers.create(consultation.id);
    this.inferring = true;
    if (measurement) {
      measurement.voiceLateAnswer = true;
      measurement.acknowledgementMs = Math.max(0, Date.now() - Date.parse(measurement.startedAt));
    }
    const subject = question.trim();
    this.acknowledge({
      status: 'ready', message: subject && subject.length <= 30 ? `調べます。『${subject}』ですね。` : '調べます。',
      pendingAnswerId: this.id, consultationId: consultation.id, consultation,
      evidence: [], needsClarification: false, clarificationMessage: null
    });
    // An upstream responder may ignore its signal. Still release the turn on timeout or cancellation.
    let onAbort: () => void;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      return await Promise.race([respond(), aborted]);
    } finally {
      signal.removeEventListener('abort', onAbort!);
      this.inferring = false;
    }
  }
}
