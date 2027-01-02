import type { PartMeasurementDrawingDimension } from '@raspi-system/shared-types';

export type PartMeasurementProcessGroup = 'cutting' | 'grinding';

/** POST /part-measurement/templates の templateScope（API と同期） */
export type PartMeasurementTemplateScope = 'three_key' | 'fhincd_resource' | 'fhinmei_only';

export type SelfInspectionMode = 'full' | 'single' | 'first_last' | 'fixed_count';

export type PartMeasurementSheetStatus = 'DRAFT' | 'FINALIZED' | 'CANCELLED' | 'INVALIDATED';

export type PartMeasurementResolvedCandidate = {
  scheduleRowId: string;
  fseiban: string;
  productNo: string;
  fhincd: string;
  fhinmei: string;
  resourceCd: string;
  fkojun: number | null;
  machineName: string | null;
};

export type InspectionDrawingCalloutDim = {
  dir: 'x' | 'y';
  baseXRatio: number;
  baseYRatio: number;
  offsetRatio: number;
};

export type PlacementOrigin = { pointKey: string; proposalId?: string };
export type PlacementFeedback = { runId: string; processGroup: PartMeasurementProcessGroup; saveId: string };

export type PartMeasurementTemplateItemDto = {
  placementOrigin?: PlacementOrigin;
  id: string;
  sortOrder: number;
  datumSurface: string;
  measurementPoint: string;
  measurementLabel: string;
  /** 図面上の番号など（任意） */
  displayMarker: string | null;
  unit: string | null;
  allowNegative: boolean;
  decimalPlaces: number;
  /** 図面中心UI: 0–1（任意） */
  markerXRatio: string | null;
  markerYRatio: string | null;
  /** 指差し先端: 0–1（任意。null=なし） */
  calloutTipXRatio?: string | null;
  calloutTipYRatio?: string | null;
  calloutDims?: InspectionDrawingCalloutDim[] | null;
  nominalValue: string | null;
  lowerLimit: string | null;
  upperLimit: string | null;
  /** measured | through（未指定は measured） */
  depthMode?: 'measured' | 'through';
  /** numeric=数値公差、judgement=管用ネジ形状のOK/NG */
  valueKind?: 'numeric' | 'judgement';
};

/** 図面1枚。FIHNCD に紐づけない再利用単位。 */
export type PartMeasurementVisualTemplateDto = {
  id: string;
  name: string;
  /** 例: /api/storage/part-measurement-drawings/{uuid}.png */
  drawingImageRelativePath: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
};

export type PartMeasurementDrawingOcrStatus = 'pending' | 'processing' | 'completed' | 'failed';

export type PartMeasurementDrawingOcrStatusDto = {
  id: string;
  visualTemplateId: string;
  status: PartMeasurementDrawingOcrStatus;
  ocrVersion: string;
  drawingImageFingerprint: string;
  engine: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  tokenCount: number;
  payloadBytes: number;
  queuePriority: number;
  attemptCount: number;
  failureReason: string | null;
  ocrStartedAt: string | null;
  ocrFinishedAt: string | null;
  lastQueuedAt: string | null;
  nextAttemptAt: string | null;
  updatedAt: string;
  /** 夜間に DGX で作った寸法マップ（GET /ocr が一緒に返す） */
  dimensionMap?: PartMeasurementDrawingDimensionMapSummaryDto;
};

export type PartMeasurementDrawingDimensionMapSummaryDto = {
  status: 'completed' | 'none';
  dimensionCount: number;
  finishedAt: string | null;
  /** 寸法があるときだけ返る。画面側の候補計算に使う */
  image?: { width: number; height: number };
  dimensions?: PartMeasurementDrawingDimension[];
};

export type PartMeasurementDrawingCandidateSource = 'dimensionMap' | 'ocr';

export type PartMeasurementDrawingOcrCandidateDto = {
  valueText: string;
  rawText: string;
  confidence: number | null;
  score: number;
  distanceRatio: number;
  xRatio: number;
  yRatio: number;
  widthRatio: number;
  heightRatio: number;
  passKind: 'full' | 'tile' | 'frame';
  preprocessKind: 'raw' | 'lineSuppressed' | 'boxedFrame';
  rotation: number;
  /** 寸法マップ由来の候補だけが持つ */
  source?: PartMeasurementDrawingCandidateSource;
  dimensionText?: string;
  dimensionKind?: string;
  /** 上下限の案（± の相対値）。導けないものは null */
  suggestedUpperTolerance?: string | null;
  suggestedLowerTolerance?: string | null;
};

export type PartMeasurementDrawingOcrCandidateResponseDto = {
  status: PartMeasurementDrawingOcrStatus;
  source?: PartMeasurementDrawingCandidateSource;
  candidates: PartMeasurementDrawingOcrCandidateDto[];
  cache: PartMeasurementDrawingOcrStatusDto;
};

/** GET /part-measurement/templates/candidates の matchKind（API と同期） */
export type PartMeasurementTemplateMatchKind =
  | 'exact_resource'
  | 'two_key_fhincd_resource'
  | 'one_key_fhinmei';

export type PartMeasurementTemplateSiblingGroupDto = {
  id: string;
  displayName: string;
  fhincd: string;
  processGroup: PartMeasurementProcessGroup | null;
  fkojun?: string;
  activeResourceCds: string[];
  createdAt?: string | null;
  updatedAt?: string | null;
};

/** キオスク検査図面一覧（要約のみ。測定点詳細は含まない） */
export type KioskInspectionDrawingTemplateSummaryDto = {
  id: string;
  fhincd: string;
  resourceCd: string;
  fkojun?: string;
  processGroup: PartMeasurementProcessGroup | null;
  name: string;
  version: number;
  isActive: boolean;
  selfInspectionMode: SelfInspectionMode;
  selfInspectionFixedCount: number | null;
  /** API 互換（fixed_count 時は fixedCount と同値） */
  selfInspectionSampleSize: number | null;
  visualTemplateId: string | null;
  visualTemplate: PartMeasurementVisualTemplateDto | null;
  siblingGroupId: string | null;
  siblingGroup: PartMeasurementTemplateSiblingGroupDto | null;
  itemCount: number;
  /** テンプレート保存日時（Prisma @updatedAt） */
  updatedAt: string;
};

export type PartMeasurementTemplateDto = {
  runId?: string;
  id: string;
  fhincd: string;
  resourceCd: string;
  fkojun?: string;
  /** 正本（切削/研削）のみ。候補テンプレでは null */
  processGroup: PartMeasurementProcessGroup | null;
  templateScope: PartMeasurementTemplateScope;
  candidateFhinmei: string | null;
  name: string;
  version: number;
  isActive: boolean;
  selfInspectionMode: SelfInspectionMode;
  selfInspectionFixedCount: number | null;
  /** API 互換（fixed_count 時は fixedCount と同値） */
  selfInspectionSampleSize: number | null;
  visualTemplateId: string | null;
  visualTemplate: PartMeasurementVisualTemplateDto | null;
  siblingGroupId: string | null;
  siblingGroup: PartMeasurementTemplateSiblingGroupDto | null;
  items: PartMeasurementTemplateItemDto[];
};

export type SelfInspectionStatus = 'not_started' | 'in_progress' | 'review_pending' | 'completed';

export type SelfInspectionMeasurementReviewStatus =
  | 'NOT_REQUIRED'
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED';

export type SelfInspectionInspectorMeasurementState =
  | 'not_required'
  | 'pending'
  | 'in_progress'
  | 'complete';

export type SelfInspectionInspectorMeasurementJudgementStatus =
  | 'NOT_EVALUATED'
  | 'FINAL_OK'
  | 'FINAL_NG';

export type SelfInspectionDecisionWorkflow =
  | 'LEGACY_RECORD_APPROVAL'
  | 'INSPECTOR_FINAL_JUDGEMENT';

export type SelfInspectionRecordApprovalState =
  | 'input_incomplete'
  | 'inspector_measurement_pending'
  | 'registration_incomplete'
  | 'final_judgement_pending'
  | 'finalization_ready'
  | 'approvable'
  | 'approved'
  | 'completed';

export type SelfInspectionRecordApprovalScope = 'completed_records';

export type SelfInspectionRecordApprovalDto = {
  id: string;
  approvedAt: string;
  approverEmployeeId: string | null;
  approverEmployeeCodeSnapshot: string;
  approverEmployeeNameSnapshot: string;
  comment: string | null;
  clientDeviceId: string | null;
  clientDeviceNameSnapshot: string | null;
};

export type SelfInspectionRegistrationPolicyDto = {
  key: string;
  requireMeasuringInstrumentTag: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
};

export type SelfInspectionPaperReportStatus =
  | 'ISSUED'
  | 'OCR_REVIEW'
  | 'IMPORTED'
  | 'SUPERSEDED'
  | 'CANCELLED';

export type SelfInspectionPaperOcrReviewStatus = 'OCR_REVIEW' | 'CONFIRMED' | 'CANCELLED';

export type SelfInspectionItemInvalidationState =
  | 'NOT_STARTED'
  | 'IN_PROGRESS'
  | 'REVIEW_PENDING'
  | 'COMPLETED'
  | 'APPROVED';

export type SelfInspectionItemInvalidationTargetDto =
  | {
      kind: 'session';
      sessionId: string;
    }
  | {
      kind: 'schedule_row';
      scheduleRowId: string;
      templateId: string;
      productNo: string;
      processGroup: PartMeasurementProcessGroup;
      resourceCd: string;
      fseiban: string;
      fhincd: string;
      fhinmei: string;
    };

export type SelfInspectionItemInvalidationDto = {
  id: string;
  itemBusinessKey: string;
  requestId: string;
  sessionId: string | null;
  scheduleRowId: string;
  sourceState: SelfInspectionItemInvalidationState;
  templateIdSnapshot: string | null;
  productNoSnapshot: string;
  processGroupSnapshot: 'CUTTING' | 'GRINDING';
  resourceCdSnapshot: string;
  fseibanSnapshot: string | null;
  fhincdSnapshot: string;
  fhinmeiSnapshot: string;
  machineNameSnapshot: string | null;
  plannedQuantitySnapshot: number | null;
  expectedEntryCountSnapshot: number | null;
  reason: string;
  invalidatedByUsernameSnapshot: string | null;
  invalidatedByClientDeviceId: string | null;
  invalidatedByClientDeviceNameSnapshot: string | null;
  invalidatedAt: string;
  createdAt: string;
};

export type SelfInspectionItemInvalidationsListDto = {
  invalidations: SelfInspectionItemInvalidationDto[];
  listLimit: number;
  truncated: boolean;
};

export type SelfInspectionInvalidationHistoryValueDto = {
  id: string;
  templateItemId: string;
  value: string | null;
  judgementResult?: 'PASS' | 'FAIL' | null;
  inspectorValue?: string | null;
  inspectorJudgementResult?: 'PASS' | 'FAIL' | null;
  finalJudgementStatus?: 'FINAL_OK' | 'FINAL_NG' | null;
  judgedAt?: string | null;
  reviewStatus?: SelfInspectionMeasurementReviewStatus;
  templateItem: {
    displayMarker: string | null;
    measurementLabel: string;
    unit: string | null;
  };
};

export type SelfInspectionInvalidationHistoryEntryDto = {
  id: string;
  entryIndex: number;
  createdByEmployeeNameSnapshot?: string | null;
  inspectorEmployeeNameSnapshot?: string | null;
  values: SelfInspectionInvalidationHistoryValueDto[];
};

export type SelfInspectionItemInvalidationDetailDto = SelfInspectionItemInvalidationDto & {
  session: null | {
    id: string;
    startedAt: string | null;
    completedAt: string | null;
    recordApproval: SelfInspectionRecordApprovalDto | null;
    entries: SelfInspectionInvalidationHistoryEntryDto[];
    inspectorEntries: SelfInspectionInvalidationHistoryEntryDto[];
    paperReports: Array<
      SelfInspectionPaperReportDto & {
        pages: Array<
          SelfInspectionPaperReportPageDto & {
            ocrReviews: SelfInspectionPaperOcrReviewDto[];
          }
        >;
      }
    >;
  };
};

export type SelfInspectionPaperReportPageDto = {
  id: string;
  reportId: string;
  pageCode: string;
  pageNumber: number;
  qrPayload: string;
  entryIndexFrom: number | null;
  entryIndexTo: number | null;
  markerNoFrom: number | null;
  markerNoTo: number | null;
  createdAt: string;
};

export type SelfInspectionPaperReportDto = {
  id: string;
  sessionId: string;
  scheduleRowId: string;
  templateId: string;
  status: SelfInspectionPaperReportStatus;
  issuedAt: string;
  supersededAt: string | null;
  importedAt: string | null;
  cancelledAt: string | null;
  clientDeviceId: string | null;
  plannedQuantity: number;
  templateVersion: number;
  createdAt: string;
  updatedAt: string;
  pages: SelfInspectionPaperReportPageDto[];
};

export type SelfInspectionPaperReportPrintDto = {
  /** resourceCd は検査記録の資源。反映の途中の古い API は返さない */
  report: SelfInspectionPaperReportDto & { resourceCd?: string };
  template: PartMeasurementTemplateDto;
};

export type SelfInspectionPaperOcrValueDto = {
  entryIndex: number;
  templateItemId: string;
  value: string | number | null;
  confidence?: number | null;
};

export type SelfInspectionPaperOcrReviewDto = {
  id: string;
  reportId: string;
  pageId: string | null;
  status: SelfInspectionPaperOcrReviewStatus;
  qrPayload: string | null;
  imageStoragePath: string | null;
  ocrCandidateValues: unknown;
  confirmedValues: unknown;
  confirmedByActorId: string | null;
  confirmedByActorName: string | null;
  confirmedAt: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
};

export type SelfInspectionSessionSummaryDto = {
  id: string;
  sessionBusinessKey: string;
  templateId: string;
  templateName: string;
  productNo: string;
  fseiban: string | null;
  fhincd: string;
  fhinmei: string;
  processGroup: PartMeasurementProcessGroup;
  resourceCd: string;
  scheduleRowId: string | null;
  /** 生産日程の工順。一覧の返事だけに入る */
  fkojun?: string | null;
  machineName: string | null;
  plannedQuantity: number;
  expectedEntryCount: number;
  /** 完了・入力範囲の実効必要件数（旧形式修復後は expected と一致） */
  requiredEntryCount: number;
  /** 旧形式で操作不能なときの案内（再作成導線） */
  entryCountBlockedReason?: string | null;
  completedEntryCount: number;
  /** 公差外入力のうち現場リーダー承認待ちの測定値数 */
  pendingReviewCount: number;
  /** entry 登録済み測定者氏名（entryIndex 昇順・重複除去） */
  participantEmployeeNames: string[];
  /** NFC 検索用の測定者 ID・氏名（entryIndex 昇順・従業員 ID 重複除去） */
  participantEmployees?: Array<{
    employeeId: string;
    displayName: string;
  }>;
  selfInspectionMode: SelfInspectionMode;
  selfInspectionFixedCount: number | null;
  /** API 互換（fixed_count 時は fixedCount と同値） */
  selfInspectionSampleSize: number | null;
  status: SelfInspectionStatus;
  startedAt: string | null;
  completedAt: string | null;
  recordApprovalRequiredAt: string | null;
  recordApprovalWorkflowStartedAt: string | null;
  decisionWorkflow: SelfInspectionDecisionWorkflow;
  inspectorRemeasurementRequiredAt: string | null;
  inspectorMeasurementState: SelfInspectionInspectorMeasurementState;
  inspectorRequiredEntryCount: number;
  inspectorCompletedRequiredEntryCount: number;
  inspectorMissingRequiredEntryCount: number;
  inspectorIncompleteValueEntryCount: number;
  updatedAt: string;
};

export type SelfInspectionSessionsListDto = {
  sessions: SelfInspectionSessionSummaryDto[];
  listLimit: number;
  truncated: boolean;
};

export type SelfInspectionMeasurementValueDto = {
  id: string;
  templateItemId: string;
  value: string | null;
  judgementResult?: 'PASS' | 'FAIL' | null;
  reviewStatus: SelfInspectionMeasurementReviewStatus;
  outOfToleranceAcknowledgedAt: string | null;
  approvedAt: string | null;
  approvedByUserId: string | null;
  approvedByUsername: string | null;
  approvalComment: string | null;
  operatorMeasurementValueId?: string | null;
  operatorValueSnapshot?: string | null;
  operatorJudgementResultSnapshot?: 'PASS' | 'FAIL' | null;
  differenceValue?: string | null;
  operatorReviewStatus?: SelfInspectionMeasurementReviewStatus | null;
  judgementStatus?: SelfInspectionInspectorMeasurementJudgementStatus;
  judgedAt?: string | null;
  judgementComment?: string | null;
  updatedAt?: string;
};

export type SelfInspectionEntryValuePayload = {
  templateItemId: string;
  value?: string | number | null;
  judgementResult?: 'PASS' | 'FAIL' | null;
  outOfToleranceAcknowledged?: boolean;
};

export type SelfInspectionOutOfToleranceReviewValueDto = {
  id: string;
  entryId: string;
  entryIndex: number;
  entrySlotKind: 'single' | 'first' | 'last' | 'fixed';
  entrySlotLabel: string;
  templateItemId: string;
  displayMarker: string | null;
  datumSurface: string;
  measurementPoint: string;
  measurementLabel: string;
  unit: string | null;
  valueKind?: 'numeric' | 'judgement';
  value: string | null;
  judgementResult?: 'PASS' | 'FAIL' | null;
  lowerLimit: string | null;
  upperLimit: string | null;
  outOfToleranceAcknowledgedAt: string | null;
  updatedAt: string;
};

export type SelfInspectionOutOfToleranceReviewSessionDto = SelfInspectionSessionSummaryDto & {
  values: SelfInspectionOutOfToleranceReviewValueDto[];
};

export type SelfInspectionOutOfToleranceReviewsListDto = {
  sessions: SelfInspectionOutOfToleranceReviewSessionDto[];
};

export type SelfInspectionRecordApprovalSessionListItemDto = SelfInspectionSessionSummaryDto & {
  recordApprovalState: SelfInspectionRecordApprovalState;
  recordApproval: SelfInspectionRecordApprovalDto | null;
  completedRequiredEntryCount: number;
  missingRequiredEntryCount: number;
  incompleteValueEntryCount: number;
  incompleteRegistrationEntryCount: number;
  inspectorCompletedRequiredEntryCount: number;
  inspectorMissingRequiredEntryCount: number;
  inspectorIncompleteValueEntryCount: number;
  inspectorIncompleteRegistrationEntryCount: number;
};

export type SelfInspectionRecordApprovalsListDto = {
  sessions: SelfInspectionRecordApprovalSessionListItemDto[];
  listLimit: number;
  truncated: boolean;
};

export type SelfInspectionLotEntryDto = {
  id: string;
  entryIndex: number;
  entrySlotKind: 'single' | 'first' | 'last' | 'fixed';
  entrySlotLabel: string;
  persistenceStatus: 'draft' | 'confirmed';
  createdByEmployeeId: string | null;
  createdByEmployeeNameSnapshot: string | null;
  inspectorEmployeeId?: string | null;
  inspectorEmployeeCodeSnapshot?: string | null;
  inspectorEmployeeNameSnapshot?: string | null;
  measuringInstrumentId: string | null;
  measuringInstrumentManagementNumberSnapshot: string | null;
  measuringInstrumentNameSnapshot: string | null;
  measuringInstrumentTagUidSnapshot: string | null;
  instrumentUsages: SelfInspectionLotEntryInstrumentUsageDto[];
  createdAt: string;
  updatedAt: string;
  values: SelfInspectionMeasurementValueDto[];
};

export type SelfInspectionLotEntryInstrumentUsageDto = {
  id: string;
  measuringInstrumentId: string | null;
  loanId: string | null;
  measuringInstrumentManagementNumberSnapshot: string;
  measuringInstrumentNameSnapshot: string;
  measuringInstrumentTagUidSnapshot: string | null;
  preUseInspectedAt: string;
  createdAt: string;
  updatedAt: string;
};

export type SelfInspectionRecordApprovalEntryValueDto = {
  id: string | null;
  templateItemId: string;
  displayMarker: string | null;
  datumSurface: string;
  measurementPoint: string;
  measurementLabel: string;
  unit: string | null;
  valueKind?: 'numeric' | 'judgement';
  value: string | null;
  judgementResult?: 'PASS' | 'FAIL' | null;
  nominalValue: string | null;
  lowerLimit: string | null;
  upperLimit: string | null;
  isWithinTolerance: boolean | null;
  reviewStatus: SelfInspectionMeasurementReviewStatus | null;
  outOfToleranceAcknowledgedAt: string | null;
  approvedAt: string | null;
  updatedAt: string | null;
  inspectorValueId: string | null;
  inspectorValue: string | null;
  inspectorJudgementResult?: 'PASS' | 'FAIL' | null;
  operatorValueSnapshot: string | null;
  operatorJudgementResultSnapshot?: 'PASS' | 'FAIL' | null;
  differenceValue: string | null;
  inspectorJudgementStatus: SelfInspectionInspectorMeasurementJudgementStatus | null;
  inspectorJudgedAt: string | null;
  inspectorJudgementComment: string | null;
  inspectorUpdatedAt: string | null;
};

export type SelfInspectionRecordApprovalRequiredEntryDto = {
  entryIndex: number;
  entrySlotKind: 'single' | 'first' | 'last' | 'fixed';
  entrySlotLabel: string;
  state: 'input_incomplete' | 'registration_incomplete' | 'ready';
  entry: Omit<SelfInspectionLotEntryDto, 'values' | 'entrySlotKind' | 'entrySlotLabel'> | null;
  inspectorEntry:
    | (Omit<SelfInspectionLotEntryDto, 'values' | 'entrySlotKind' | 'entrySlotLabel' | 'createdByEmployeeId' | 'createdByEmployeeNameSnapshot'> & {
        inspectorEmployeeId: string | null;
        inspectorEmployeeCodeSnapshot: string | null;
        inspectorEmployeeNameSnapshot: string | null;
        clientDeviceId: string | null;
        clientDeviceNameSnapshot: string | null;
      })
    | null;
  values: SelfInspectionRecordApprovalEntryValueDto[];
};

export type SelfInspectionRecordApprovalSessionDetailDto =
  SelfInspectionRecordApprovalSessionListItemDto & {
    requiredEntries: SelfInspectionRecordApprovalRequiredEntryDto[];
  };

export type SelfInspectionSessionDetailDto = SelfInspectionSessionSummaryDto & {
  recordApproval: SelfInspectionRecordApprovalDto | null;
  template: PartMeasurementTemplateDto;
  /** 測定値は含まない（大量件数対策）。値は focusedEntry を参照 */
  entries: SelfInspectionLotEntryDto[];
  operatorEntries?: SelfInspectionLotEntryDto[];
  /** 検査員画面で表示する、作業者確定・検査員測定の個体別状態 */
  inspectorSlotStates?: SelfInspectionInspectorSlotStateDto[];
  /** `entryIndex` クエリ指定時のみ、当該入力件の測定値 */
  focusedEntry?: SelfInspectionLotEntryDto | null;
  /** 検査員画面のみ。`entryIndex` 指定かつ作業者確定済みのときの作業者の測定値 */
  focusedOperatorValues?: Array<{
    templateItemId: string;
    value: string | null;
    judgementResult: 'PASS' | 'FAIL' | null;
  }>;
};

export type SelfInspectionInspectorSlotStateDto = {
  entryIndex: number;
  operatorState: 'missing' | 'draft' | 'confirmed';
  inspectorState: 'not_started' | 'in_progress' | 'complete';
};

export type PartMeasurementTemplateCandidateDto = {
  matchKind: PartMeasurementTemplateMatchKind;
  selectable: boolean;
  itemCount: number;
  template: PartMeasurementTemplateDto;
};

/** `/kiosk/part-measurement/template/pick` へ渡す location state */
export type KioskPartMeasurementTemplatePickLocationState = {
  productNo: string;
  fseiban: string;
  fhincd: string;
  fhinmei: string;
  resourceCd: string;
  fkojun?: string | null;
  processGroup: PartMeasurementProcessGroup;
  machineName: string | null;
  scheduleRowId?: string | null;
  scannedBarcodeRaw?: string | null;
  /** 既存セッションへ子シート追加するとき */
  sessionId?: string | null;
  /** 既に使っているテンプレID（再選択不可） */
  usedTemplateIds?: string[];
};

/** GET /part-measurement/sheets/:id の session ブロック */
export type PartMeasurementSessionSummaryDto = {
  id: string;
  productNo: string;
  processGroup: PartMeasurementProcessGroup;
  resourceCd: string;
  completedAt: string | null;
  sheets: Array<{
    id: string;
    status: PartMeasurementSheetStatus;
    templateId: string | null;
    templateName: string | null;
    updatedAt: string;
  }>;
};

export type PartMeasurementSheetDto = {
  id: string;
  sessionId: string;
  status: PartMeasurementSheetStatus;
  productNo: string;
  fseiban: string;
  fhincd: string;
  fhinmei: string;
  machineName: string | null;
  resourceCdSnapshot: string | null;
  processGroupSnapshot: PartMeasurementProcessGroup;
  employeeId: string | null;
  employeeNameSnapshot: string | null;
  createdByEmployeeId: string | null;
  createdByEmployeeNameSnapshot: string | null;
  finalizedByEmployeeId: string | null;
  finalizedByEmployeeNameSnapshot: string | null;
  quantity: number | null;
  scannedBarcodeRaw: string | null;
  templateId: string | null;
  clientDeviceId: string | null;
  clientDeviceName: string | null;
  editLockClientDeviceId: string | null;
  editLockExpiresAt: string | null;
  editLockClientDeviceName: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  invalidatedAt: string | null;
  invalidatedReason: string | null;
  createdAt: string;
  updatedAt: string;
  finalizedAt: string | null;
  template: PartMeasurementTemplateDto | null;
  results: Array<{ id: string; pieceIndex: number; templateItemId: string; value: string | null; updatedAt: string }>;
  employee: { id: string; displayName: string; employeeCode: string } | null;
};

/** POST/PATCH/GET 記録表系で共通の `{ sheet, session }` 戻り */
export type PartMeasurementSheetWithSession = {
  sheet: PartMeasurementSheetDto;
  session: PartMeasurementSessionSummaryDto | null;
};

export type ResolveTicketResponse = {
  processGroup: PartMeasurementProcessGroup;
  ambiguous: boolean;
  fhincdMismatch: boolean;
  candidates: PartMeasurementResolvedCandidate[];
  selected: PartMeasurementResolvedCandidate | null;
  template: PartMeasurementTemplateDto | null;
};

export type PartMeasurementFindOrOpenHeader = {
  productNo: string;
  fseiban: string;
  fhincd: string;
  fhinmei: string;
  machineName: string | null;
  resourceCd: string;
  processGroup: PartMeasurementProcessGroup;
};

export type FindOrOpenPartMeasurementResponse =
  | { mode: 'resume_draft'; sheet: PartMeasurementSheetDto; session: PartMeasurementSessionSummaryDto | null }
  | { mode: 'created_draft'; sheet: PartMeasurementSheetDto; session: PartMeasurementSessionSummaryDto | null }
  | { mode: 'view_finalized'; sheet: PartMeasurementSheetDto; session: PartMeasurementSessionSummaryDto | null }
  | { mode: 'needs_resolve'; sheet: null; session: null; header: null }
  | { mode: 'needs_template'; sheet: null; session: null; header: PartMeasurementFindOrOpenHeader };
