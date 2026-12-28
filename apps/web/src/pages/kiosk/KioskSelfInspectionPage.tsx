import clsx from 'clsx';

import { Button } from '../../components/ui/Button';
import { kioskButtonPrimaryClassName, kioskButtonSecondaryClassName, kioskPageTitleClassName, kioskPanelClassName } from '../../features/kiosk/kioskTheme';
import { KioskPlantToggleButton } from '../../features/kiosk/plant/KioskPlantToggleButton';
import { useKioskPlant } from '../../features/kiosk/plant/useKioskPlant';
import { SelfInspectionFilterCombobox } from '../../features/part-measurement/SelfInspectionFilterCombobox';
import { SelfInspectionItemInvalidationDialog } from '../../features/part-measurement/SelfInspectionItemInvalidationDialog';
import { KIOSK_SELF_INSPECTION_RECORD_APPROVALS_PATH } from '../../features/part-measurement/selfInspectionRoutes';
import { SelfInspectionTable } from '../../features/part-measurement/SelfInspectionTable';
import { SelfInspectionWorkflowModal } from '../../features/part-measurement/SelfInspectionWorkflowModal';
import { WorkInstructionPartCandidateDialog } from '../../features/work-instructions/WorkInstructionPartCandidateDialog';
import { WorkInstructionTargetChips } from '../../features/work-instructions/WorkInstructionTargetChips';
import { WorkInstructionViewerDialog } from '../../features/work-instructions/WorkInstructionViewerDialog';

import { CANDIDATE_MIN_TEXT_SEARCH_LENGTH, CANDIDATE_PAGE_SIZE, useSelfInspectionList } from './useSelfInspectionList';

export function KioskSelfInspectionPage() {
  const [plant, setPlant] = useKioskPlant();
  return <SelfInspectionList key={plant} plant={plant} onPlantChange={setPlant} />;
}

function SelfInspectionList({ plant, onPlantChange }: React.ComponentProps<typeof KioskPlantToggleButton>) {
  const {
    isIssuingPaper, movementScanArmed, setHidScanTarget, setScanStatus, handleStartMovementScan,
    nameScanArmed, setNameScanArmed, handleStartNameScan, navigate, productNo, productOptions,
    handleProductFilterChange, resourceCd, resourceOptions, handleResourceFilterChange, handleClear,
    scanFocusRef, scanStatus, instructionTargets, instructionTargetCounts,
    instructionSimilarMatch, openInstructionTarget, instructionManualErrorMessage,
    canShortenPartNumber, shortenPartNumber, canRestorePartNumber, restorePartNumber, partScanArmed,
    handleStartPartScan, hasSearchInput, isTextSearchTooShort, candidateSearchPending, candidateSearchFailed,
    resourceWipPending, hasListFilters, rows, page, hasMore, searchTableRows,
    handleOpenInvalidation, setInspectionWorkflowTarget, hasScannedProductFilter,
    exactScannedProductNo, scheduleQuery, setPage, wipListTruncated, wipListLimit, wipListPending, wipListFailed,
    employeeFilter, wipTableRows, instructionTarget,
    instructionPartNumber, instructionGroupQuery, instructionManualSequence,
    instructionHasWorkInstruction, nonconformitiesQuery, closeInstructionViewer,
    instructionCandidateDialog, instructionCandidatePageSize, selectInstructionCandidate,
    changeInstructionCandidatePage, closeInstructionCandidateDialog, inspectionWorkflowTarget,
    paperIssueInFlight, handleOpenInspectionDigitalInput, handleOpenInspectionPaperPrint,
    invalidationRow, invalidateItemMutation, invalidationError, setInvalidationRow,
    setInvalidationError, handleConfirmInvalidation,
  } = useSelfInspectionList(plant);

  const scanStatusClassName =
    scanStatus?.kind === 'error'
      ? 'border-rose-400/40 bg-rose-400/10 text-rose-100'
      : scanStatus?.kind === 'success'
        ? 'border-emerald-400/40 bg-emerald-400/10 text-emerald-100'
        : scanStatus
          ? 'border-cyan-400/40 bg-cyan-400/10 text-cyan-100'
          : 'border-transparent text-white/40';

  return (
    <div inert={isIssuingPaper} className="flex min-h-0 flex-1 flex-col gap-2 bg-slate-800 p-2 text-white">
      <div
        className={clsx(
          kioskPanelClassName,
          'flex h-[60px] shrink-0 flex-nowrap items-center gap-1.5 px-2 min-[1536px]:gap-2'
        )}
      >
        <h1 className={clsx(kioskPageTitleClassName, 'shrink-0 whitespace-nowrap')}>自主検査</h1>
        <KioskPlantToggleButton plant={plant} disabled={isIssuingPaper} onPlantChange={onPlantChange} />
        <button
          type="button"
          className={clsx(
            movementScanArmed ? kioskButtonPrimaryClassName : kioskButtonSecondaryClassName,
            'shrink-0 whitespace-nowrap !px-2 text-sm min-[1536px]:!px-4 min-[1536px]:text-base'
          )}
          onClick={() => {
            if (movementScanArmed) {
              setHidScanTarget(null);
              setScanStatus(null);
            } else {
              handleStartMovementScan();
            }
          }}
        >
          {movementScanArmed ? 'スキャン中止' : '移動票スキャン'}
        </button>
        <button
          type="button"
          className={clsx(
            nameScanArmed ? kioskButtonPrimaryClassName : kioskButtonSecondaryClassName,
            'shrink-0 whitespace-nowrap !px-2 text-sm min-[1536px]:!px-4 min-[1536px]:text-base'
          )}
          onClick={() => {
            if (nameScanArmed) {
              setNameScanArmed(false);
              setScanStatus(null);
            } else {
              handleStartNameScan();
            }
          }}
        >
          {nameScanArmed ? 'スキャン中止' : '氏名スキャン'}
        </button>
        <button
          type="button"
          className={clsx(
            kioskButtonSecondaryClassName,
            'shrink-0 whitespace-nowrap !px-2 text-sm min-[1536px]:!px-4 min-[1536px]:text-base'
          )}
          onClick={() => navigate(KIOSK_SELF_INSPECTION_RECORD_APPROVALS_PATH)}
        >
          記録確認・承認
        </button>
        <SelfInspectionFilterCombobox
          ariaLabel="製造order / 製番 / 品番"
          value={productNo}
          placeholder="製造order・製番・品番"
          options={productOptions}
          className="w-[12rem] min-[1536px]:w-[15rem]"
          dropdownClassName="w-[28rem]"
          onChange={handleProductFilterChange}
          onSelect={handleProductFilterChange}
        />
        <SelfInspectionFilterCombobox
          ariaLabel="資源CD"
          value={resourceCd}
          placeholder="581"
          options={resourceOptions}
          className="w-[5.5rem] min-[1536px]:w-[7.5rem]"
          dropdownClassName="w-[10rem]"
          onChange={handleResourceFilterChange}
          onSelect={handleResourceFilterChange}
        />
        <Button
          type="button"
          variant="ghostOnDark"
          className="min-h-11 shrink-0 !px-2 text-sm min-[1536px]:!px-3 min-[1536px]:text-base"
          onClick={handleClear}
        >
          クリア
        </Button>
        <div
          ref={scanFocusRef}
          tabIndex={-1}
          role="status"
          aria-live="polite"
          title={scanStatus?.message}
          className={clsx(
            'truncate rounded border px-2 py-1 text-xs font-semibold outline-none',
            instructionTargets.length > 0 && scanStatus?.kind !== 'error' ? 'sr-only' : 'min-w-[7rem] flex-1',
            scanStatusClassName
          )}
        >
          {scanStatus?.message ?? ''}
        </div>
        <WorkInstructionTargetChips
          targets={instructionTargets}
          counts={instructionTargetCounts}
          similarMatch={instructionSimilarMatch}
          onSelect={(target) => {
            setHidScanTarget(null);
            setNameScanArmed(false);
            openInstructionTarget(target);
          }}
        />
        {instructionManualErrorMessage ? <p role="alert" title={instructionManualErrorMessage} className="max-w-[9rem] shrink-0 truncate text-xs text-rose-100">{instructionManualErrorMessage}</p> : null}
        <button
          type="button"
          aria-label="部品番号を1文字削除"
          title="部品番号を1文字削除"
          className={clsx(kioskButtonSecondaryClassName, 'min-h-11 min-w-11 shrink-0 !px-2 text-xl')}
          disabled={!canShortenPartNumber}
          onClick={shortenPartNumber}
        >
          ←
        </button>
        <button
          type="button"
          aria-label="部品番号を1文字復活"
          title="部品番号を1文字復活"
          className={clsx(kioskButtonSecondaryClassName, 'min-h-11 min-w-11 shrink-0 !px-2 text-xl')}
          disabled={!canRestorePartNumber}
          onClick={restorePartNumber}
        >
          →
        </button>
        <button
          type="button"
          className={clsx(
            partScanArmed ? kioskButtonPrimaryClassName : kioskButtonSecondaryClassName,
            'shrink-0 whitespace-nowrap !px-2 text-sm min-[1536px]:!px-4 min-[1536px]:text-base'
          )}
          onClick={() => {
            if (partScanArmed) {
              setHidScanTarget(null);
              setScanStatus(null);
            } else {
              handleStartPartScan();
            }
          }}
        >
          {partScanArmed ? 'スキャン中止' : '部品番号スキャン'}
        </button>
      </div>

      <main className="min-h-0 flex-1 overflow-auto rounded border border-white/15 bg-slate-950/45 p-2">
        {hasSearchInput ? (
          isTextSearchTooShort ? (
            <div className="py-12 text-center text-white/60">
              製造order・製番・品番は {CANDIDATE_MIN_TEXT_SEARCH_LENGTH} 文字以上で検索してください（資源CD のみでも可）。
            </div>
          ) : candidateSearchPending || resourceWipPending || !hasListFilters ? (
            <div className="py-12 text-center text-white/60">検索候補を読込中…</div>
          ) : (
            <>
              {searchTableRows.length > 0 ? (
                <>
                  <div className="mb-2 flex items-center justify-between gap-3 text-xs text-white/55">
                    <span>検索結果（開始 / 再開候補）</span>
                    <span>
                      {page} ページ目（1ページ {CANDIDATE_PAGE_SIZE}件）
                      {hasMore ? ' — 続きあり' : ''}
                    </span>
                  </div>
                  <SelfInspectionTable
                    rows={searchTableRows}
                    onInvalidate={handleOpenInvalidation}
                    onCandidateSelect={(id) => {
                      const target = rows.find((row) => row.id === id);
                      if (target) setInspectionWorkflowTarget(target);
                    }}
                  />
                </>
              ) : (
                <div className="py-12 text-center text-white/60">
                  {candidateSearchFailed
                    ? '検索できませんでした。'
                    : hasMore
                    ? 'さらに検索しています。条件を絞るか、しばらくしてから再度お試しください。'
                    : hasScannedProductFilter
                      ? `スキャンした製造order「${exactScannedProductNo}」の自主検査対象候補がありません。`
                      : '自主検査対象の候補がありません。'}
                </div>
              )}
              {hasMore || page > 1 ? (
                <div className="mt-3 flex flex-wrap justify-center gap-2">
                  <Button
                    type="button"
                    variant="ghostOnDark"
                    className="min-h-11"
                    disabled={page <= 1 || scheduleQuery.isFetching}
                    onClick={() => setPage((current) => Math.max(1, current - 1))}
                  >
                    前のページ
                  </Button>
                  <Button
                    type="button"
                    variant="ghostOnDark"
                    className="min-h-11"
                    disabled={!hasMore || scheduleQuery.isFetching}
                    onClick={() => setPage((current) => current + 1)}
                  >
                    次のページ
                  </Button>
                </div>
              ) : null}
            </>
          )
        ) : (
          <>
            {wipListTruncated ? (
              <p className="mb-2 rounded border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-amber-100">
                仕掛中は最新 {wipListLimit} 件まで表示しています。それより古いセッションは検索対象外です。
              </p>
            ) : null}
            {wipListPending && wipTableRows.length === 0 ? (
              <div className="py-12 text-center text-white/60">仕掛中を読込中…</div>
            ) : wipTableRows.length === 0 ? !wipListTruncated && (
              <div className="py-12 text-center text-white/60">
                {wipListFailed
                  ? '仕掛中を読み込めませんでした。'
                  : employeeFilter
                  ? `氏名「${employeeFilter.displayName}」の仕掛中自主検査はありません。`
                  : '仕掛中の自主検査はありません。検索して新規開始できます。'}
              </div>
            ) : (
              <>
                {employeeFilter ? (
                  <div className="mb-2 flex justify-end text-xs text-white/55">
                    <span>氏名: {employeeFilter.displayName}</span>
                  </div>
                ) : null}
                <SelfInspectionTable rows={wipTableRows} onInvalidate={handleOpenInvalidation}
                  onCandidateSelect={() => undefined} />
              </>
            )}
          </>
        )}
      </main>
      <WorkInstructionViewerDialog
        isOpen={instructionTarget !== null}
        partNumber={instructionPartNumber}
        shootingTarget={instructionTarget ?? ''}
        group={instructionGroupQuery.data}
        manualSequence={instructionManualSequence}
        hasWorkInstruction={instructionHasWorkInstruction}
        isLoading={instructionGroupQuery.isLoading}
        errorMessage={
          instructionGroupQuery.isError ? '作業要領書の読み込みに失敗しました。' : undefined
        }
        nonconformityItems={nonconformitiesQuery.data}
        nonconformityIsLoading={nonconformitiesQuery.isLoading}
        nonconformityErrorMessage={
          nonconformitiesQuery.isError ? '不適合情報を取得できませんでした。' : undefined
        }
        onRetryNonconformities={() => void nonconformitiesQuery.refetch()}
        onEdit={() => {
          const params = new URLSearchParams({
            partNumber: instructionPartNumber,
            shootingTarget: instructionTarget ?? ''
          });
          navigate(`/kiosk/part-measurement/self-inspection/work-instructions/edit?${params.toString()}`);
        }}
        onClose={closeInstructionViewer}
      />
      <WorkInstructionPartCandidateDialog
        isOpen={instructionCandidateDialog.isOpen}
        matchedPrefix={instructionCandidateDialog.matchedPrefix}
        candidates={instructionCandidateDialog.candidates}
        offset={instructionCandidateDialog.offset}
        pageSize={instructionCandidatePageSize}
        hasMore={instructionCandidateDialog.hasMore}
        isLoading={instructionCandidateDialog.isLoading}
        errorMessage={instructionCandidateDialog.errorMessage}
        onSelect={selectInstructionCandidate}
        onPageChange={changeInstructionCandidatePage}
        onClose={closeInstructionCandidateDialog}
      />
      <SelfInspectionWorkflowModal
        key={inspectionWorkflowTarget?.scheduleRowId}
        target={inspectionWorkflowTarget}
        isIssuingPaper={isIssuingPaper}
        onClose={() => { if (!paperIssueInFlight.current) setInspectionWorkflowTarget(null); }}
        onOpenDigitalInput={handleOpenInspectionDigitalInput}
        onOpenPaperPrint={(target, resourceCd) => void handleOpenInspectionPaperPrint(target, resourceCd)}
      />
      <SelfInspectionItemInvalidationDialog
        row={invalidationRow}
        isSubmitting={invalidateItemMutation.isPending}
        errorMessage={invalidationError}
        onClose={() => {
          if (invalidateItemMutation.isPending) return;
          setInvalidationRow(null);
          setInvalidationError(null);
        }}
        onConfirm={handleConfirmInvalidation}
      />
    </div>
  );
}
