export const KIOSK_ASSEMBLY_PATH_PREFIX = '/kiosk/assembly';
export const KIOSK_ASSEMBLY_HOME_PATH = KIOSK_ASSEMBLY_PATH_PREFIX;
export const KIOSK_ASSEMBLY_ARRIVAL_PATH = `${KIOSK_ASSEMBLY_PATH_PREFIX}/arrival`;
export const KIOSK_ASSEMBLY_LIBRARY_PATH = `${KIOSK_ASSEMBLY_PATH_PREFIX}/library`;
export const KIOSK_ASSEMBLY_TRAINING_PATH = `${KIOSK_ASSEMBLY_PATH_PREFIX}/training`;
export const KIOSK_ASSEMBLY_PROCEDURE_ORDER_SETTINGS_PATH = `${KIOSK_ASSEMBLY_PATH_PREFIX}/procedure-order-settings`;
export const KIOSK_ASSEMBLY_RECORD_APPROVALS_PATH = `${KIOSK_ASSEMBLY_PATH_PREFIX}/record-approvals`;
export const KIOSK_ASSEMBLY_TRACEABILITY_PATH = `${KIOSK_ASSEMBLY_PATH_PREFIX}/traceability`;
export const KIOSK_ASSEMBLY_PROCEDURE_DOCUMENT_EDIT_PATH = `${KIOSK_ASSEMBLY_PATH_PREFIX}/procedure-documents`;

export function kioskAssemblyProcedureDocumentEditPath(documentId: string): string {
  return `${KIOSK_ASSEMBLY_PROCEDURE_DOCUMENT_EDIT_PATH}/${encodeURIComponent(documentId)}/edit`;
}

export function kioskAssemblyTraceabilityPath(params?: { workId?: string | null }): string {
  const workId = params?.workId?.trim();
  return workId ? `${KIOSK_ASSEMBLY_TRACEABILITY_PATH}?workId=${encodeURIComponent(workId)}` : KIOSK_ASSEMBLY_TRACEABILITY_PATH;
}

export function kioskAssemblyRecordApprovalPath(params?: { sessionId?: string | null }): string {
  const query = new URLSearchParams();
  const sessionId = params?.sessionId?.trim();
  if (sessionId) query.set('sessionId', sessionId);
  const suffix = query.toString();
  return suffix ? `${KIOSK_ASSEMBLY_RECORD_APPROVALS_PATH}?${suffix}` : KIOSK_ASSEMBLY_RECORD_APPROVALS_PATH;
}

export function parseAssemblyRecordApprovalSearch(search: string): { sessionId: string | null } {
  return { sessionId: new URLSearchParams(search).get('sessionId') };
}
export const KIOSK_ASSEMBLY_TEMPLATE_NEW_PATH = `${KIOSK_ASSEMBLY_PATH_PREFIX}/templates/new`;

export function kioskAssemblyTemplateEditPath(templateId: string): string {
  return `${KIOSK_ASSEMBLY_PATH_PREFIX}/templates/${encodeURIComponent(templateId)}/edit`;
}

export function kioskAssemblyWorkSessionPath(sessionId: string): string {
  return `${KIOSK_ASSEMBLY_PATH_PREFIX}/work-sessions/${encodeURIComponent(sessionId)}`;
}

export type AssemblyLibraryFocus = 'procedures' | 'templates';

export function kioskAssemblyLibraryPath(params?: {
  focus?: AssemblyLibraryFocus;
  modelCode?: string | null;
}): string {
  const query = new URLSearchParams();
  if (params?.focus) query.set('focus', params.focus);
  const modelCode = params?.modelCode?.trim();
  if (modelCode) query.set('modelCode', modelCode);
  const suffix = query.toString();
  return suffix ? `${KIOSK_ASSEMBLY_LIBRARY_PATH}?${suffix}` : KIOSK_ASSEMBLY_LIBRARY_PATH;
}

export function parseAssemblyLibrarySearch(search: string): {
  focus: AssemblyLibraryFocus | null;
  modelCode: string | null;
} {
  const query = new URLSearchParams(search);
  const focusValue = query.get('focus');
  const focus = focusValue === 'procedures' || focusValue === 'templates' ? focusValue : null;
  return { focus, modelCode: query.get('modelCode') };
}

export function kioskAssemblyProcedureOrderSettingsPath(params?: { machineName?: string | null }): string {
  const query = new URLSearchParams();
  const machineName = params?.machineName?.trim();
  if (machineName) query.set('machineName', machineName);
  const suffix = query.toString();
  return suffix ? `${KIOSK_ASSEMBLY_PROCEDURE_ORDER_SETTINGS_PATH}?${suffix}` : KIOSK_ASSEMBLY_PROCEDURE_ORDER_SETTINGS_PATH;
}

export function kioskAssemblyTemplateNewPath(params?: {
  procedureDocumentId?: string;
  sourceTemplateId?: string;
}): string {
  const query = new URLSearchParams();
  if (params?.procedureDocumentId) query.set('procedureDocumentId', params.procedureDocumentId);
  if (params?.sourceTemplateId) query.set('sourceTemplateId', params.sourceTemplateId);
  const suffix = query.toString();
  return suffix ? `${KIOSK_ASSEMBLY_TEMPLATE_NEW_PATH}?${suffix}` : KIOSK_ASSEMBLY_TEMPLATE_NEW_PATH;
}

export function parseAssemblyTemplateNewSearch(search: string): {
  procedureDocumentId: string | null;
  sourceTemplateId: string | null;
} {
  const query = new URLSearchParams(search);
  return {
    procedureDocumentId: query.get('procedureDocumentId'),
    sourceTemplateId: query.get('sourceTemplateId')
  };
}

export function parseAssemblyProcedureOrderSettingsSearch(search: string): { machineName: string | null } {
  return { machineName: new URLSearchParams(search).get('machineName') };
}

export const KIOSK_ASSEMBLY_MANUALS_PATH = `${KIOSK_ASSEMBLY_PATH_PREFIX}/manuals`;
export const KIOSK_ASSEMBLY_PHOTO_PROCESS_DRAFT_PATH = `${KIOSK_ASSEMBLY_MANUALS_PATH}/photo-process-draft`;
export const KIOSK_ASSEMBLY_MANUALS_WORKSHOP_PATH = `${KIOSK_ASSEMBLY_MANUALS_PATH}/workshop`;

function manualsPath(path: string, params?: { model?: string | null; part?: string | null; common?: string | null; process?: string | null }): string {
  const query = new URLSearchParams();
  if (params?.common) query.set('common', '1');
  if (params?.model?.trim()) query.set('model', params.model.trim());
  if (params?.part?.trim()) query.set('part', params.part.trim());
  if (params?.process?.trim()) query.set('process', params.process.trim());
  const suffix = query.toString();
  return suffix ? `${path}?${suffix}` : path;
}

export function kioskAssemblyManualsPath(params?: { model?: string | null; part?: string | null; common?: string | null; process?: string | null }): string {
  return manualsPath(KIOSK_ASSEMBLY_MANUALS_PATH, params);
}

export function kioskAssemblyManualsWorkshopPath(params?: { model?: string | null; part?: string | null; common?: string | null; process?: string | null }): string {
  return manualsPath(KIOSK_ASSEMBLY_MANUALS_WORKSHOP_PATH, params);
}

export const KIOSK_ASSEMBLY_CHECK_SHEETS_PATH = `${KIOSK_ASSEMBLY_PATH_PREFIX}/check-sheets`;
export const KIOSK_ASSEMBLY_CHECK_SHEET_PATH = `${KIOSK_ASSEMBLY_PATH_PREFIX}/check-sheets/:sheetId`;
export function kioskAssemblyCheckSheetPath(sheetId: string): string {
  return `${KIOSK_ASSEMBLY_PATH_PREFIX}/check-sheets/${encodeURIComponent(sheetId)}`;
}
