import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, vi } from 'vitest';

import { clearManualLists } from './procedure-manual-list-cache';

const mocks = vi.hoisted(() => ({ splits: vi.fn(), semantic: vi.fn(), thumbnail: vi.fn(), knowledgeThumbnail: vi.fn(), workInstructionThumbnail: vi.fn(), createDocument: vi.fn(), count: vi.fn(), list: vi.fn(), ingest: vi.fn(), file: vi.fn(), discard: vi.fn(), restore: vi.fn(), unplace: vi.fn(), knowledge: vi.fn(), knowledgeImage: vi.fn(), importKnowledge: vi.fn(), workInstructions: vi.fn(), workInstructionImage: vi.fn(), importWorkInstructions: vi.fn() }));
vi.mock('../../../api/client', () => ({
  getProcedureMaterialSplitSuggestions: mocks.splits,
  countProcedureVideos: async () => 0,
  getProcedureManualOverview: async () => ({ processes: [] }),
  listProcedureManualModels: async () => [], listProcedureManualProcesses: async () => [],
  getProcedureManualAssignments: vi.fn(), listAssemblyProcedureDocumentSummaries: vi.fn(),
  getAssemblyProcedureDocumentRevisions: vi.fn(), getKioskDocuments: vi.fn(), replaceProcedureManualAssignments: vi.fn(),
  countProcedureMaterials: mocks.count, listProcedureMaterials: mocks.list, ingestProcedureMaterialsGmail: mocks.ingest, getProcedureMaterialFile: mocks.file, getProcedureMaterialThumbnail: mocks.thumbnail, getProcedureKnowledgeThumbnail: mocks.knowledgeThumbnail, getProcedureWorkInstructionThumbnail: mocks.workInstructionThumbnail,
  listProcedureKnowledgeCandidates: mocks.knowledge, getProcedureKnowledgeImage: mocks.knowledgeImage, importProcedureKnowledge: mocks.importKnowledge,
  createProcedureMaterialDocument: mocks.createDocument, semanticSearchProcedureMaterials: mocks.semantic,
  listProcedureWorkInstructionCandidates: mocks.workInstructions, getProcedureWorkInstructionImage: mocks.workInstructionImage, importProcedureWorkInstructions: mocks.importWorkInstructions,
  discardProcedureMaterial: mocks.discard, restoreProcedureMaterial: mocks.restore, unplaceProcedureMaterial: mocks.unplace,
}));
vi.mock('../AssemblyProcedureSequenceViewer', () => ({ AssemblyProcedureSequenceViewer: () => null }));

export { mocks };
export const text = { origin: 'GMAIL', id: 'text', kind: 'TEXT', text: '締付手順\n二行目\n三行目', subjectHint: 'DFD1 組立', fromEmail: 'sender@example.com', receivedAt: '2026-10-05T03:00:00Z', discardedAt: null, placedAt: null, documentId: null };
export const photo = { ...text, id: 'photo', kind: 'PHOTO', text: null, originalFileName: '手順.png' };

export function setupMaterialShelfTests() {
  beforeEach(() => {
    clearManualLists();
    vi.resetAllMocks(); localStorage.clear(); mocks.count.mockResolvedValue(0); mocks.list.mockResolvedValue([text, photo]); mocks.file.mockResolvedValue(new Blob(['photo'], { type: 'image/png' }));
    mocks.ingest.mockResolvedValue({ shelfOrigins: ['GMAIL'], scanned: 2, processed: 2, saved: 2, checkSheets: 1, duplicate: 0, skipped: 1, retryable: 0, deferred: 0, skippedAttachments: 1, errors: [], messages: [{ messageId: 'unsupported', reason: '本文が空で、対応する写真がありません', warnings: [] }] });
    mocks.knowledge.mockResolvedValue({ enabled: false, items: [] });
    mocks.knowledgeImage.mockResolvedValue(new Blob(['knowledge'])); mocks.knowledgeThumbnail.mockResolvedValue(new Blob(['knowledge-thumbnail']));
    mocks.importKnowledge.mockResolvedValue({ imported: 2, duplicate: 0, failed: [] });
    mocks.workInstructions.mockResolvedValue({ items: [] });
    mocks.workInstructionImage.mockResolvedValue(new Blob(['work-instruction'])); mocks.workInstructionThumbnail.mockResolvedValue(new Blob(['work-thumbnail'])); mocks.thumbnail.mockResolvedValue(new Blob(['thumbnail']));
    mocks.importWorkInstructions.mockResolvedValue({ imported: 2, duplicate: 0, failed: [] });
    mocks.splits.mockResolvedValue({ status: 'disabled', boundaries: [] });
    mocks.semantic.mockResolvedValue({ available: true, mode: 'semantic', items: [] });
    mocks.discard.mockResolvedValue(undefined); mocks.restore.mockResolvedValue(undefined);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo'); vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
}

export async function enterQuery(value = '締付') {
  await screen.findAllByRole('checkbox', { name: 'DFD1 組立' });
  fireEvent.change(screen.getByRole('searchbox', { name: '意味で探す言葉' }), { target: { value } });
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '意味で探す' }).disabled).toBe(false);
}

export async function pressShelfWord(field: string, word: string) {
  fireEvent.click(screen.getByRole('button', { name: '検索' }));
  fireEvent.click(screen.getByRole('button', { name: field }));
  for (const key of word) {
    const button = screen.getByRole<HTMLButtonElement>('button', { name: key });
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
  }
}
