import { procedurePhotoShootingTargets, type AssemblyProcedureOverlayElement, type ProcedurePhotoShootingTarget } from '@raspi-system/shared-types';

import type { PendingMaterialPlacement } from './documentEditorMaterialPlacements';

export type AssemblyDocumentEditorRecoveryRecord = {
  version: 1;
  documentId: string;
  baseUpdatedAt: string | null;
  editVersion: number;
  savedAt: string;
  elements: AssemblyProcedureOverlayElement[];
  shootingTarget?: ProcedurePhotoShootingTarget;
  materialPlacements?: PendingMaterialPlacement[];
};

export type AssemblyDocumentEditorRecoveryMatch = Pick<
  AssemblyDocumentEditorRecoveryRecord,
  'documentId' | 'baseUpdatedAt' | 'editVersion'
>;

export function assemblyDocumentEditorRecoveryKey(documentId: string): string {
  return `kiosk-assembly-procedure-document-editor:${documentId}`;
}

export function readAssemblyDocumentEditorRecovery(
  storage: Storage,
  documentId: string,
  expected?: Pick<AssemblyDocumentEditorRecoveryRecord, 'baseUpdatedAt' | 'editVersion'>
): AssemblyDocumentEditorRecoveryRecord | null {
  const raw = storage.getItem(assemblyDocumentEditorRecoveryKey(documentId));
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<AssemblyDocumentEditorRecoveryRecord>;
    if (
      value.version !== 1 ||
      value.documentId !== documentId ||
      !Array.isArray(value.elements) ||
      typeof value.editVersion !== 'number' ||
      (value.shootingTarget !== undefined && !procedurePhotoShootingTargets.includes(value.shootingTarget))
    ) {
      return null;
    }
    if (
      expected &&
      (value.editVersion !== expected.editVersion || value.baseUpdatedAt !== expected.baseUpdatedAt)
    ) {
      return null;
    }
    return value as AssemblyDocumentEditorRecoveryRecord;
  } catch {
    return null;
  }
}

export function writeAssemblyDocumentEditorRecovery(
  storage: Storage,
  record: AssemblyDocumentEditorRecoveryRecord
): void {
  // Employee tag authorization belongs only to the current in-memory history.
  const materialPlacements = record.materialPlacements?.map(({ elementId, materialId, assetId, fallbackAssetId, rotatedAssetIds, sharpenedAssetIds }) => ({
    elementId, materialId, ...(assetId !== undefined ? { assetId } : {}), ...(fallbackAssetId !== undefined ? { fallbackAssetId } : {}),
    ...(rotatedAssetIds?.length ? { rotatedAssetIds } : {}),
    ...(sharpenedAssetIds?.length ? { sharpenedAssetIds } : {})
  }));
  storage.setItem(assemblyDocumentEditorRecoveryKey(record.documentId), JSON.stringify({ ...record, materialPlacements }));
}

export function clearAssemblyDocumentEditorRecovery(storage: Storage, documentId: string): void {
  storage.removeItem(assemblyDocumentEditorRecoveryKey(documentId));
}
