import { PrismaClientKnownRequestError } from '@prisma/client/runtime/client';
import { ZodError } from 'zod';
import { ApiError, DomainHttpError } from './errors.js';
import { getSqlState, isSerializationFailure } from './serialization-failure.js';

/** Unreachable or closed connections, and transaction and pool timeouts: the same request can succeed later. */
const TRANSIENT_PRISMA_CODES = ['P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2028', 'P2037'];
/** Connection (not 08P01, which fails on every attempt), resource, lock-wait, cancellation and server shutdown failures. */
const TRANSIENT_SQL_STATE = /^(0800[01346]|53...|55P03|57014|57P0[123])$/;
/** Raw SQL reports a socket failure as P2010 with only the adapter's kind and no SQLSTATE. */
const TRANSIENT_ADAPTER_KINDS = ['DatabaseNotReachable', 'ConnectionClosed', 'SocketTimeout', 'TooManyConnections'];

// Offline queues discard a request on 400 but send it again on 503.
function isTransientDatabaseError(error: PrismaClientKnownRequestError): boolean {
  if (isSerializationFailure(error) || TRANSIENT_PRISMA_CODES.includes(error.code)) return true;
  if (error.code !== 'P2010') return false;
  const adapterError = error.meta?.driverAdapterError as { cause?: { kind?: string } } | undefined;
  return TRANSIENT_SQL_STATE.test(getSqlState(error) ?? '') || TRANSIENT_ADAPTER_KINDS.includes(adapterError?.cause?.kind ?? '');
}

// The error code used for diagnostics; some existing responses deliberately omit it.
export function classifyErrorResponse(error: unknown): { status: number; errorCode: string } {
  const record = typeof error === 'object' && error !== null ? error as Record<string, unknown> : undefined;
  if (record && 'validation' in record) return { status: 400, errorCode: 'SCHEMA_VALIDATION_ERROR' };
  if (error instanceof ApiError || error instanceof DomainHttpError) {
    return { status: error.statusCode, errorCode: error.code || `API_ERROR_${error.statusCode}` };
  }
  if (error instanceof ZodError) return { status: 400, errorCode: 'VALIDATION_ERROR' };
  if (error instanceof PrismaClientKnownRequestError) {
    if (isTransientDatabaseError(error)) return { status: 503, errorCode: error.code };
    return { status: error.code === 'P2025' ? 404 : 400, errorCode: error.code };
  }
  if (typeof record?.code === 'string' && ['P2025', 'P2002', 'P2003'].includes(record.code)) {
    return { status: record.code === 'P2025' ? 404 : 400, errorCode: record.code };
  }
  const status = typeof record?.statusCode === 'number' ? record.statusCode : undefined;
  return { status: status ?? 500, errorCode: status ? `HTTP_${status}` : 'UNHANDLED_ERROR' };
}
