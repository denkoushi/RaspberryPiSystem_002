import { getSqlState as sessakuPieceSqlState } from '../../../lib/serialization-failure.js';

export { sessakuPieceSqlState };

export function isAutoUnitSplitBusyError(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === 'P2028' || code === 'P2024' || ['55P03', '57014'].includes(sessakuPieceSqlState(error) ?? '');
}
