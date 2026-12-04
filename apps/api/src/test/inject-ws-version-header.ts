import type { FastifyInstance } from 'fastify';

// injectWS uses a numeric Sec-WebSocket-Version header, while Node provides an HTTP string.
// ws 8.23 rejects the numeric value, so convert it before @fastify/websocket handles the upgrade.
export function normalizeInjectWsVersionHeader(app: FastifyInstance): void {
  app.server.prependListener('upgrade', (request) => {
    const version: unknown = request.headers['sec-websocket-version'];
    if (typeof version === 'number') request.headers['sec-websocket-version'] = String(version);
  });
}
