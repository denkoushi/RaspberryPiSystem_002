import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { resolveActiveAssemblyOperatorNfcUid } from '../assembly/assembly-operator-nfc-resolve.service.js';

export async function resolveTrainingEmployee(rawUid: string) {
  if (!rawUid.trim()) throw new ApiError(400, 'NFC UIDが必要です', undefined, 'NFC_UID_REQUIRED');
  const resolved = await resolveActiveAssemblyOperatorNfcUid(prisma, rawUid);
  return {
    id: resolved.employeeId,
    employeeCode: resolved.employeeCode,
    displayName: resolved.displayName,
    nfcTagUid: resolved.nfcTagUid
  };
}
