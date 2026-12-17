import { toUpperTrimmedCode } from '../../lib/string-normalize.js';

export const SENDAI_MACHINE_NUMBER_PREFIX = 'SENDAI:';

export function sendaiMachineNumber(resourceCd: string): string {
  return `${SENDAI_MACHINE_NUMBER_PREFIX}${resourceCd}`;
}

export function isSendaiMachineNumber(n: string | null | undefined): boolean {
  return n?.startsWith(SENDAI_MACHINE_NUMBER_PREFIX) ?? false;
}

export type MachineFactory = 'MISHIMA' | 'SENDAI';

export function resolveMachineFactory(resourceCd: string | null | undefined, sendaiResourceCds: ReadonlySet<string>): MachineFactory {
  const normalized = toUpperTrimmedCode(resourceCd ?? '');
  return normalized && sendaiResourceCds.has(normalized) ? 'SENDAI' : 'MISHIMA';
}
