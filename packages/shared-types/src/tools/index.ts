/**
 * ツール管理モジュールの型定義
 */
export type {
  ItemLoanAnalyticsByEmployeeRow,
  ItemLoanAnalyticsByItemRow,
  ItemLoanAnalyticsMeta,
  ItemLoanAnalyticsMonthlyPoint,
  ItemLoanAnalyticsResponse,
  ItemLoanAnalyticsSummary
} from './item-loan-analytics.js';
import type { PhotoToolHumanLabelQuality } from './loan-card-display.js';
import type { MeasuringInstrument } from '../measuring-instruments/index.js';
import type { RiggingGear } from '../rigging/index.js';
export { formatClientDeviceLocationLabel } from './client-device-location.js';
export { formatInventoryLabelNumber, normalizeToolValue, type InventoryToolScope, type InventoryCompartment, type InventoryDashboard, type InventoryVariantField, type InventoryVariantGroup, type InventoryValueVariants } from './item-inventory.js';
export {
  PHOTO_LOAN_CARD_PRIMARY_LABEL,
  resolvePhotoLoanToolDisplayLabel,
  type PhotoToolHumanLabelQuality,
} from './loan-card-display.js';
export {
  PHOTO_TOOL_VLM_LABEL_PROVENANCE,
  PHOTO_TOOL_VLM_LABEL_PROVENANCE_LIST,
  type PhotoToolVlmLabelProvenance,
} from './photo-tool-vlm-label-provenance.js';

export interface Employee {
  id: string;
  employeeCode: string;
  displayName: string;
  lastName?: string | null;
  firstName?: string | null;
  nfcTagUid?: string | null;
  department?: string | null; // 部署（例: 製造部）
  section?: string | null; // セクション（例: 機械課）
  positionName?: string | null;
  nameKana?: string | null; // フリガナ
  contact?: string | null;
  status: 'ACTIVE' | 'INACTIVE' | 'SUSPENDED';
  createdAt: string;
  updatedAt: string;
}

export interface Item {
  id: string;
  itemCode: string;
  name: string;
  description?: string | null;
  nfcTagUid?: string | null;
  category?: string | null;
  storageLocation?: string | null;
  status: 'AVAILABLE' | 'IN_USE' | 'MAINTENANCE' | 'RETIRED';
  notes?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClientDevice {
  id: string;
  isSignage?: boolean;
  signagePreviewTargetDeviceId?: string | null;
  name: string;
  location?: string | null;
  defaultMode?: 'PHOTO' | 'TAG' | null; // デフォルト: 'TAG'
}

export interface Loan {
  id: string;
  borrowedAt: string;
  dueAt?: string | null;
  returnedAt?: string | null;
  notes?: string | null;
  photoUrl?: string | null; // 写真のURL（写真撮影持出機能で使用）
  photoTakenAt?: string | null; // 撮影日時（写真撮影持出機能で使用）
  /** VLM が付与した表示用工具名（マスタ Item 非紐づけ） */
  photoToolDisplayName?: string | null;
  /** 人が確定した表示用工具名（ある場合は VLM より優先） */
  photoToolHumanDisplayName?: string | null;
  photoToolHumanQuality?: PhotoToolHumanLabelQuality | null;
  photoToolHumanReviewedAt?: string | null;
  photoToolHumanReviewedByUserId?: string | null;
  employee: Employee;
  item: Item | null; // 写真撮影持出機能ではnullになる可能性がある
  measuringInstrumentId?: string | null;
  measuringInstrument?: MeasuringInstrument | null;
  riggingGearId?: string | null;
  riggingGear?: RiggingGear | null;
  client?: ClientDevice | null;
}

export interface Transaction {
  id: string;
  action: 'BORROW' | 'RETURN' | 'ADJUST';
  createdAt: string;
  loan?: Loan | null;
  actorEmployee?: Employee | null;
  performedByUser?: {
    id: string;
    username: string;
  } | null;
  client?: ClientDevice | null;
  details?: Record<string, unknown> | null;
}

export interface BorrowPayload {
  eventKey?: string;
  readAt?: string;
  itemTagUid: string;
  employeeTagUid: string;
  clientId?: string;
  dueAt?: string;
  note?: string | null;
}

export interface ReturnPayload {
  eventKey?: string;
  readAt?: string;
  loanId: string;
  clientId?: string;
  note?: string | null;
}
