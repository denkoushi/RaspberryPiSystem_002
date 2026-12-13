import type { LoggerOptions } from 'pino';
import { SENSITIVE_HEADER_NAMES } from './log-headers.js';

const HEADER_NAMES = [...new Set([...SENSITIVE_HEADER_NAMES, 'set-cookie'])];
const SECRET_KEYS = ['password', 'token', 'accessToken', 'refreshToken', 'secret', 'apiKey', 'clientKey'];

const headerPath = (prefix: string, name: string): string =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? `${prefix}.${name}` : `${prefix}["${name}"]`;

export const PINO_REDACT_PATHS: string[] = [
  ...HEADER_NAMES.flatMap((name) => [
    headerPath('req.headers', name),
    headerPath('headers', name),
    headerPath('*.headers', name),
    headerPath('res.headers', name)
  ]),
  ...SECRET_KEYS.flatMap((key) => [key, `*.${key}`, `*.*.${key}`])
];

export const PINO_REDACT_OPTIONS: NonNullable<LoggerOptions['redact']> = {
  paths: PINO_REDACT_PATHS,
  censor: '[REDACTED]'
};
