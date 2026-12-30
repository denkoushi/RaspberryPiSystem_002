import { isMissingFileError } from '../../lib/fs-errors.js';
import { logger } from '../../lib/logger.js';
import type {
  WorkInstructionAssetView,
  WorkInstructionGroupView,
  WorkInstructionGroupSummaryView,
  WorkInstructionImportMessageView,
  WorkInstructionPartCandidatePageView,
  WorkInstructionPartAliasView,
  WorkInstructionRowView,
} from './domain/types.js';
import type {
  WorkInstructionGroupLookup,
  WorkInstructionPublishedGroupsByKeys,
  WorkInstructionGroupsQuery,
  WorkInstructionImportMessagesQuery,
  WorkInstructionPartCandidatesQuery,
  WorkInstructionPublishedTextSearchQuery,
  UpsertWorkInstructionPartAliasInput,
  WorkInstructionRepository,
  WorkInstructionRowsQuery,
  SetupPhotoQuery,
} from './repositories/work-instruction-repository.port.js';
import type { SetupPhotoWidth, WorkInstructionFileStorePort } from './work-instruction-file-store.adapter.js';

export type WorkInstructionAssetResponse = {
  asset: WorkInstructionAssetView;
  bytes: Buffer;
};

/** Read-only application facade shared by HTTP routes and future API clients. */
export class WorkInstructionReadService {
  constructor(
    private readonly repository: WorkInstructionRepository,
    private readonly files: WorkInstructionFileStorePort
  ) {}

  readGroup(input: { partNumber: string; shootingTarget: string }): Promise<WorkInstructionGroupView | null> {
    return this.repository.readGroup(input);
  }

  readPublishedGroup(input: { partNumber: string; shootingTarget: string }): Promise<WorkInstructionGroupView | null> {
    return this.repository.readPublishedGroup
      ? this.repository.readPublishedGroup(input)
      : this.repository.readGroup(input);
  }

  async readPublishedGroupsByKeys(keys: ReadonlyArray<WorkInstructionGroupLookup>): Promise<WorkInstructionPublishedGroupsByKeys> {
    if (this.repository.readPublishedGroupsByKeys) return this.repository.readPublishedGroupsByKeys(keys);
    return new Map(await Promise.all(keys.map(async (key) => [
      JSON.stringify([key.partNumber, key.shootingTarget]), await this.readPublishedGroup(key)
    ] as const)));
  }

  readGroups(input: WorkInstructionGroupsQuery): Promise<ReadonlyArray<WorkInstructionGroupSummaryView>> {
    return this.repository.readGroups(input);
  }

  readPublishedGroups(input: WorkInstructionGroupsQuery): Promise<ReadonlyArray<WorkInstructionGroupSummaryView>> {
    return this.repository.readPublishedGroups
      ? this.repository.readPublishedGroups(input)
      : this.repository.readGroups(input);
  }

  searchPublishedGroups(input: WorkInstructionPublishedTextSearchQuery) {
    return this.repository.searchPublishedGroups(input);
  }

  readPublishedGroupsByPartName(query: string): Promise<ReadonlyArray<WorkInstructionGroupSummaryView>> {
    return this.repository.readPublishedGroupsByPartName(query);
  }

  readPublishedPartCandidates(input: WorkInstructionPartCandidatesQuery): Promise<WorkInstructionPartCandidatePageView> {
    return this.repository.readPublishedPartCandidates(input);
  }

  readPublishedPartAlias(scannedPartNumber: string): Promise<WorkInstructionPartAliasView | null> {
    return this.repository.readPublishedPartAlias(scannedPartNumber);
  }

  upsertPartAlias(input: UpsertWorkInstructionPartAliasInput): Promise<WorkInstructionPartAliasView> {
    return this.repository.upsertPartAlias(input);
  }

  readRows(input: WorkInstructionRowsQuery): Promise<ReadonlyArray<WorkInstructionRowView>> {
    return this.repository.readRows(input);
  }

  readSetupPhotoManifest(version?: string) {
    return this.repository.readSetupPhotoManifest(version);
  }

  readSetupPhotos(input: SetupPhotoQuery) {
    return this.repository.readSetupPhotos(input);
  }

  readMessages(input: WorkInstructionImportMessagesQuery): Promise<ReadonlyArray<WorkInstructionImportMessageView>> {
    return this.repository.readImportMessages(input);
  }

  async readAsset(assetId: string, thumbnailWidth?: SetupPhotoWidth): Promise<WorkInstructionAssetResponse | null> {
    const asset = await this.repository.readAsset(assetId);
    if (!asset || asset.status !== 'ACTIVE') return null;
    try {
      const bytes = thumbnailWidth ? await this.files.read(asset, thumbnailWidth) : await this.files.read(asset);
      return { asset, bytes };
    } catch (error) {
      if (isMissingFileError(error)) {
        logger.error({ assetId }, 'work_instruction_asset_file_missing');
        return null;
      }
      throw error;
    }
  }
}
