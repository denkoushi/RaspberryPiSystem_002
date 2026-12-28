import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join } from 'node:path';

import { expect } from '@playwright/test';

export const board = '/kiosk/production-schedule/planning-board';
export const shellCache = 'kiosk-planning-board-shell-v1';
export const snapshotDb = 'kiosk-planning-board-offline-chunks';
export const outboxDb = 'kiosk-planning-board-outbox';

/** The board separates terminals in one browser profile by this hash of their (fixture) key. */
export const clientPartition = (clientKey: string) => createHash('sha256').update(clientKey).digest('hex');
export const workerSuffix = (clientKey: string) => '/kiosk-offline-sw.js?boardShell=1&clientHash=' + clientPartition(clientKey).slice(0, 32);

/** Builds the production-like web bundle once per output folder and returns every asset the board needs offline. */
export function prepareBoardShell(root: string, outDir: string, clientKey: string) {
  const manifest = join(root, 'app-shell-manifest.json');
  if (!existsSync(manifest)) {
    execFileSync('pnpm', ['--filter', '@raspi-system/web', 'exec', 'vite', 'build', '--outDir', outDir], {
      env: { ...process.env, NODE_ENV: 'production', VITE_API_BASE_URL: '/api',
        VITE_WS_BASE_URL: 'ws://127.0.0.1/ws', VITE_DEFAULT_CLIENT_KEY: clientKey }
    });
  }
  const chunks = JSON.parse(readFileSync(manifest, 'utf8'));
  const files = new Set<string>();
  const seen = new Set<string>();
  function visit(key: string) {
    if (seen.has(key)) return;
    seen.add(key);
    const chunk = chunks[key];
    for (const file of [chunk.file, ...chunk.css ?? [], ...chunk.assets ?? []]) {
      expect(file).toMatch(/^assets\//);
      expect(existsSync(join(root, file))).toBe(true);
      files.add('/' + file);
    }
    for (const dep of [...chunk.imports ?? [], ...chunk.dynamicImports ?? []]) visit(dep);
  }
  visit('index.html');
  expect([...files].some(file => file.endsWith('.js') && readFileSync(join(root, file), 'utf8').includes(board))).toBe(true);
  return files;
}

const types: Record<string, string> = {
  '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8',
  '.json': 'application/json', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png'
};

export type ShellState = { disconnected: boolean; unavailable: boolean };

/** Serves the built web app from `root`; `/api/*` goes to `api`. A terminal's connectivity is switched through `state`. */
export async function startShellServer<S extends ShellState>(options: {
  root: string; state: S;
  api: (req: IncomingMessage, res: ServerResponse, pathname: string) => void | Promise<void>;
  onApiRequest?: (req: IncomingMessage, pathname: string) => void;
  indexHead?: (state: S) => string;
}) {
  const { root, state, api: handleApi, onApiRequest, indexHead } = options;
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url!, 'http://127.0.0.1');
    const api = pathname.startsWith('/api/');
    if (api) onApiRequest?.(req, pathname);
    if (state.disconnected) return req.socket.destroy();
    res.setHeader('Cache-Control', 'no-store');
    if (state.unavailable && (api || pathname === '/index.html')) return res.writeHead(503).end();
    if (api) return void Promise.resolve(handleApi(req, res, pathname)).catch(() => res.destroyed || res.writeHead(502).end());
    if (pathname === '/blank') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>fixture</title>');
    const file = pathname.startsWith('/kiosk/') ? '/index.html' : pathname;
    try {
      const data = readFileSync(join(root, file));
      res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
      res.end(file === '/index.html' && indexHead ? data.toString().replace('<head>', '<head>' + indexHead(state)) : data);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise<void>((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture port');
  return {
    state, origin: 'http://127.0.0.1:' + address.port,
    close: () => new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); })
  };
}
