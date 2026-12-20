export type ProcedureMaterialState = 'unplaced' | 'placed' | 'discarded' | 'all';
export type ProcedureMaterialDto = {
  employeeTagUid?: string;
  origin: 'GMAIL' | 'KNOWLEDGE' | 'WORK_INSTRUCTION' | 'APP';
  appRef?: { photoIndex: number } | null;
  category?: string | null; note?: string | null; location?: string | null; nameId?: string | null; employeeName?: string | null;
  workInstructionRef: ProcedureWorkInstructionRef | null;
  partNumber?: string;
  partName?: string | null;
  machineNames?: string[];
  body?: string;
  knowledgeRef: { kind: 'source' | 'procedure_step'; sourceId?: string; imageId?: string; procedureId?: string; revisionNumber?: number; stepId?: string } | null;
  id: string; kind: 'TEXT' | 'PHOTO' | 'PDF'; text: string | null;
  storageKey: string | null; sha256: string | null; contentType: string | null; byteSize: number | null;
  originalFileName: string | null; width: number | null; height: number | null;
  subjectHint: string | null; fromEmail: string | null; gmailMessageId: string | null; gmailDedupeKey: string;
  receivedAt: string; documentId: string | null; placedAt: string | null; discardedAt: string | null;
  createdAt: string; updatedAt: string;
};
export type ProcedureMaterialIngestResult = {
  shelfOrigins?: Array<'GMAIL' | 'APP'>;
  scanned: number; processed: number; saved: number; checkSheets: number; duplicate: number; skipped: number; retryable: number; deferred: number;
  skippedAttachments: number; errors: string[];
  messages: Array<{
    messageId: string; status: 'saved' | 'duplicate' | 'skipped' | 'retryable'; reason?: string;
    saved: number; checkSheets: number; duplicate: number; skippedAttachments: number; trashed: boolean; warnings: string[];
  }>;
};

export type ProcedureKnowledgeCandidate = {
  candidateKey: string; kind: 'TEXT' | 'PHOTO'; title: string; summary?: string; preview: string;
  sourceLabel: string; alreadyImported: boolean; imageId?: string;
  partNumber?: string; partName?: string; machineNames?: string[]; body?: string; receivedAt?: string;
};
export type ProcedureKnowledgeCandidatesResult = { enabled: boolean; items: ProcedureKnowledgeCandidate[] };
export type ProcedureKnowledgeImportResult = { imported: number; duplicate: number; failed: Array<{ candidateKey: string; reason: string }> };

export type ProcedureWorkInstructionRef = {
  rowId: string; sourceVersionId: string; step: number; assetId: string;
  partNumber: string; shootingTarget: string; memo: string; sourceSystem?: string; sourceList?: string;
};
export type ProcedureWorkInstructionCandidate = {
  candidateKey: string; partNumber: string; partName?: string | null; shootingTarget: string; step: number; memo: string;
  assetId: string; sourceModified?: string; alreadyImported: boolean;
  machineNames?: string[];
  body?: string;
};
export type ProcedureWorkInstructionCandidatesResult = { items: ProcedureWorkInstructionCandidate[] };
export type ProcedureWorkInstructionImportResult = { imported: number; duplicate: number; failed: Array<{ candidateKey: string; reason: string }> };

export type ProcedureMaterialSplitSuggestions = {
  status: 'ok' | 'disabled' | 'unavailable';
  boundaries: Array<{ beforeId: string; afterId: string; probability: number }>;
};
