import type { FastifyReply } from 'fastify';

// 応答の前に端末が切れたら signal を abort して、待っている処理を止める。
export async function withClientDisconnectAbort<T>(reply: FastifyReply, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const abortController = new AbortController();
  const onClose = () => { if (!reply.raw.writableEnded) abortController.abort(); };
  reply.raw.once('close', onClose);
  try {
    return await run(abortController.signal);
  } finally {
    reply.raw.off('close', onClose);
  }
}
