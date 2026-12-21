import type {
  WorkInstructionApplyResult,
  WorkInstructionAssetInput,
  WorkInstructionAssetView,
  WorkInstructionCleanupCandidate,
  WorkInstructionGroupSummaryView,
  WorkInstructionGroupView,
  WorkInstructionImportMessageView,
  WorkInstructionImportOutcome,
  WorkInstructionPartCandidatePageView,
  WorkInstructionPartAliasView,
  WorkInstructionPacket,
  WorkInstructionRowView,
  WorkInstructionStagedAsset,
  WorkInstructionStepView
} from '../domain/types.js';

/** Map keys are JSON.stringify([input.partNumber, input.shootingTarget]) before normalization.
 * Invalid inputs are present with null; duplicate input tuples share one entry.
 */
export type WorkInstructionPublishedGroupsByKeys = ReadonlyMap<string, WorkInstructionGroupView | null>;
export type WorkInstructionGroupLookup = { partNumber: string; shootingTarget: string };

export type StageWorkInstructionAssetsInput = {
  assets: ReadonlyArray<WorkInstructionAssetInput>;
  now?: Date;
};

export type ApplyWorkInstructionPacketInput = {
  packet: WorkInstructionPacket;
  stagedAssets: ReadonlyArray<WorkInstructionStagedAsset>;
  now?: Date;
};

export type CleanupWorkInstructionAssetsInput = {
  now: Date;
  limit: number;
  /** Assets held by a currently running ingest are never cleanup candidates. */
  activeAssetIds?: ReadonlyArray<string>;
};

export type WorkInstructionRowsQuery = {
  partNumber?: string;
  shootingTarget?: string;
  includeUnclassified?: boolean;
  limit: number;
  offset: number;
};

export type SetupPhotoQuery = {
  q?: string;
  target?: '研削' | '切削';
  partNumber?: string;
  limit: number;
  offset: number;
};

export type SetupPhotoRow = {
  id: string;
  partNumber: string | null;
  partsName: string | null;
  machine: string | null;
  shootingTarget: string | null;
  target: NonNullable<SetupPhotoQuery['target']> | null;
  process: string | null;
  section: string | null;
  date: string;
  photos: Array<{
    assetId: string;
    memo: string;
    overlays: NonNullable<WorkInstructionStepView['overlays']>;
    overlayAssets: NonNullable<WorkInstructionStepView['overlayAssets']>;
  }>;
};

export type WorkInstructionGroupsQuery = {
  partNumber?: string;
  shootingTarget?: string;
  limit: number;
  offset: number;
};

/** Public effective-text search is evaluated against the publication pointer. */
export type WorkInstructionPublishedTextSearchQuery = WorkInstructionGroupsQuery & {
  query: string;
  /** Shelf matching also folds compatibility characters in stored public text. */
  normalizeText?: boolean;
};

export type WorkInstructionPublishedTextSearchPage = {
  groups: ReadonlyArray<WorkInstructionGroupSummaryView>;
  total: number;
  hasMore: boolean;
};

export type WorkInstructionPartCandidatesQuery = {
  prefix: string;
  fallback: boolean;
  limit: number;
  offset: number;
};

export type UpsertWorkInstructionPartAliasInput = {
  scannedPartNumber: string;
  canonicalPartNumber: string;
  lastSelectedClientDeviceId?: string | null;
  now?: Date;
};

export type WorkInstructionImportMessagesQuery = {
  limit: number;
  offset: number;
  gmailMessageIds?: ReadonlyArray<string>;
  outcome?: WorkInstructionImportOutcome;
  /** Select retry/recovery/ack-cleanup work due by this instant. Due results are oldest-first. */
  retryDueAt?: Date;
  mailCleanupPending?: boolean;
};

export type RecordWorkInstructionImportMessageInput = {
  gmailMessageId: string;
  outcome: WorkInstructionImportOutcome;
  error?: string | null;
  nextRetryAt?: Date | null;
  mailCleanupPending?: boolean;
  /** Optimistic state guard for concurrent retry/failure callbacks. */
  expectedOutcome?: WorkInstructionImportOutcome | null;
};

export type DeleteWorkInstructionAssetsInput = {
  assetIds: ReadonlyArray<string>;
};

/** Persistence boundary for the independent work-instruction domain. */
export interface WorkInstructionRepository {
  /** Insert immutable asset metadata before the filesystem write is published. */
  stageAssets(input: StageWorkInstructionAssetsInput): Promise<ReadonlyArray<WorkInstructionStagedAsset>>;

  /**
   * Apply one complete SharePoint row snapshot. The implementation obtains the
   * source identity transaction lock and publishes all step/asset pointers in
   * one database transaction.
   */
  applyPacket(input: ApplyWorkInstructionPacketInput): Promise<WorkInstructionApplyResult>;

  /**
   * Atomically claims only unreferenced eligible assets. A caller must delete
   * the returned immutable files before invoking deleteAssetRecords. Claiming
   * in the same short transaction as the eligibility check prevents an apply
   * transaction from publishing an asset while cleanup is deleting it.
   */
  claimCleanupCandidates(input: CleanupWorkInstructionAssetsInput): Promise<ReadonlyArray<WorkInstructionCleanupCandidate>>;
  deleteAssetRecords(input: DeleteWorkInstructionAssetsInput): Promise<number>;
  /** Records a durable-file deletion failure so the pending asset is retried. */
  recordAssetDeletionFailure?(input: { assetIds: ReadonlyArray<string>; error: string }): Promise<void>;

  readGroup(input: { partNumber: string; shootingTarget: string }): Promise<WorkInstructionGroupView | null>;
  /** Public kiosk projection; falls back to readGroup before version backfill. */
  readPublishedGroup?(input: { partNumber: string; shootingTarget: string }): Promise<WorkInstructionGroupView | null>;
  readPublishedGroupsByKeys?(keys: ReadonlyArray<WorkInstructionGroupLookup>): Promise<WorkInstructionPublishedGroupsByKeys>;
  readGroups(input: WorkInstructionGroupsQuery): Promise<ReadonlyArray<WorkInstructionGroupSummaryView>>;
  /** Public kiosk group summaries; falls back to latest summaries before backfill. */
  readPublishedGroups?(input: WorkInstructionGroupsQuery): Promise<ReadonlyArray<WorkInstructionGroupSummaryView>>;
  /** DB-filtered search over the published pointer and effective memo text. */
  searchPublishedGroups(input: WorkInstructionPublishedTextSearchQuery): Promise<WorkInstructionPublishedTextSearchPage>;
  readPublishedGroupsByPartName(query: string): Promise<ReadonlyArray<WorkInstructionGroupSummaryView>>;
  readPublishedPartCandidates(input: WorkInstructionPartCandidatesQuery): Promise<WorkInstructionPartCandidatePageView>;
  readPublishedPartAlias(scannedPartNumber: string): Promise<WorkInstructionPartAliasView | null>;
  upsertPartAlias(input: UpsertWorkInstructionPartAliasInput): Promise<WorkInstructionPartAliasView>;
  readRows(input: WorkInstructionRowsQuery): Promise<ReadonlyArray<WorkInstructionRowView>>;
  readSetupPhotoManifest(version?: string): Promise<{ version: string; rows: SetupPhotoRow[] } | null>;
  readSetupPhotos(input: SetupPhotoQuery): Promise<{ rows: SetupPhotoRow[]; hasMore: boolean }>;
  readAsset(assetId: string): Promise<WorkInstructionAssetView | null>;

  /**
   * Upsert an email-level result. Terminal outcomes are monotonic; callers
   * performing a concurrent transition should provide expectedOutcome so an
   * old failure cannot downgrade a successful application.
   */
  recordImportMessage(input: RecordWorkInstructionImportMessageInput): Promise<WorkInstructionImportMessageView>;
  readImportMessage(gmailMessageId: string): Promise<WorkInstructionImportMessageView | null>;
  readImportMessages(input: WorkInstructionImportMessagesQuery): Promise<ReadonlyArray<WorkInstructionImportMessageView>>;
}
