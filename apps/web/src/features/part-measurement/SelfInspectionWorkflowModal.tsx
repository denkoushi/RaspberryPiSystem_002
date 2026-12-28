import { uniqueNonEmpty } from '@raspi-system/shared-types';
import clsx from 'clsx';
import { useEffect, useMemo, useState } from 'react';

import { Dialog } from '../../components/ui/Dialog';
import {
  kioskButtonPrimaryClassName,
  kioskButtonSecondaryClassName
} from '../kiosk/kioskTheme';

export type SelfInspectionWorkflowTarget = {
  productNo: string;
  scheduleRowId: string;
  resourceCd: string;
  fseiban: string;
  fhincd: string;
  fhinmei: string;
  fkojun?: string | null;
  machineName: string | null;
  selfInspectionTemplateId: string | null;
  selfInspectionTemplateCandidates?: Array<{ id: string; name: string; resourceCd: string }>;
  selfInspectionEntryPath: string | null;
  selfInspectionResourceCds?: string[];
  selfInspectionResourceCd?: string | null;
};

type Props = {
  target: SelfInspectionWorkflowTarget | null;
  isIssuingPaper?: boolean;
  onClose: () => void;
  onOpenDigitalInput: (target: SelfInspectionWorkflowTarget, resourceCd: string) => void;
  onOpenPaperPrint: (target: SelfInspectionWorkflowTarget, resourceCd: string) => void;
};

export function SelfInspectionWorkflowModal({
  target,
  isIssuingPaper = false,
  onClose,
  onOpenDigitalInput,
  onOpenPaperPrint
}: Props) {
  const resourceOptions = useMemo(() => {
    if (!target) return [];
    const options = uniqueNonEmpty(target.selfInspectionResourceCds ?? []);
    if (target.selfInspectionResourceCd?.trim() && !options.includes(target.selfInspectionResourceCd.trim())) {
      options.push(target.selfInspectionResourceCd.trim());
    }
    if (options.length === 0 && target.resourceCd.trim()) options.push(target.resourceCd.trim());
    return options;
  }, [target]);
  const savedResourceCd = target?.selfInspectionResourceCd?.trim() ?? '';
  const [selectedResourceCd, setSelectedResourceCd] = useState('');
  useEffect(() => {
    setSelectedResourceCd((current) => {
      if (savedResourceCd) return savedResourceCd;
      if (current && resourceOptions.includes(current)) return current;
      return resourceOptions.length === 1 ? resourceOptions[0] : '';
    });
  }, [resourceOptions, savedResourceCd, target?.scheduleRowId]);
  const [templateId, setTemplateId] = useState('');
  const candidates = target?.selfInspectionTemplateCandidates;
  const selectedTemplate = candidates?.find((candidate) => candidate.id === templateId);
  const selectedTarget = target && selectedTemplate
    ? { ...target, selfInspectionTemplateId: selectedTemplate.id }
    : target;
  const selectedResourceIsValid = resourceOptions.includes(selectedResourceCd) && (!candidates?.length || !!selectedTemplate);
  const canOpenDigitalInput = Boolean(target?.selfInspectionEntryPath?.trim()) && selectedResourceIsValid;
  const canOpenPaperPrint = Boolean(target?.selfInspectionTemplateId?.trim()) && selectedResourceIsValid;

  return (
    <Dialog
      isOpen={target != null}
      onClose={onClose}
      closeOnEsc={!isIssuingPaper}
      closeOnBackdrop={!isIssuingPaper}
      title="検査方法を選択"
      size="sm"
      className="!rounded-lg !border !border-white/20 !bg-slate-900 !text-white !shadow-none [&_p.text-sm]:!text-white/60"
      titleClassName="text-base font-bold text-white"
      overlayZIndex={90}
    >
      {target ? (
        <div className="mt-3 space-y-4">
          <div className="space-y-1 border-y border-white/15 py-3 text-xs text-white/80">
            <div className="flex min-w-0 gap-2">
              <span className="shrink-0 font-semibold text-white/55">製造order</span>
              <span className="min-w-0 truncate font-mono font-bold text-white">
                {target.productNo.trim() || '—'}
              </span>
            </div>
            <div className="flex min-w-0 gap-2">
              <span className="shrink-0 font-semibold text-white/55">資源</span>
              <span className="font-mono font-bold text-white">{target.resourceCd.trim() || '—'}</span>
            </div>
            {candidates?.length ? (
              <select
                aria-label="検査図面"
                className="min-h-9 w-full rounded border border-white/20 bg-slate-800 px-2 text-sm"
                value={templateId}
                onChange={(event) => setTemplateId(event.target.value)}
                disabled={isIssuingPaper}
              >
                <option value="">図面を選択</option>
                {candidates.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>{candidate.name}（{candidate.resourceCd}）</option>
                ))}
              </select>
            ) : null}
            {resourceOptions.length > 1 || savedResourceCd ? (
              <label className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 font-semibold text-white/55">検査資源</span>
                <select
                  value={selectedResourceCd}
                  disabled={isIssuingPaper || Boolean(savedResourceCd)}
                  onChange={(event) => setSelectedResourceCd(event.target.value)}
                  className="min-h-9 min-w-0 flex-1 rounded border border-white/20 bg-slate-800 px-2 font-mono font-bold text-white disabled:opacity-70"
                >
                  {resourceOptions.length > 1 && !savedResourceCd ? <option value="">資源を選択</option> : null}
                  {resourceOptions.map((resourceCd) => <option key={resourceCd} value={resourceCd}>{resourceCd}</option>)}
                </select>
                {savedResourceCd ? <span className="shrink-0 text-white/50">記録済み</span> : null}
              </label>
            ) : null}
            <div className="flex min-w-0 gap-2">
              <span className="shrink-0 font-semibold text-white/55">部品</span>
              <span className="min-w-0 truncate font-semibold text-white">
                {target.fhincd.trim() || '—'}
                {target.fhinmei.trim() ? ` / ${target.fhinmei.trim()}` : ''}
              </span>
            </div>
            <div className="flex min-w-0 gap-2">
              <span className="shrink-0 font-semibold text-white/55">製番</span>
              <span className="min-w-0 truncate font-mono font-bold text-white">
                {target.fseiban.trim() || '—'}
              </span>
            </div>
          </div>

          <div className="grid gap-2">
            <button
              type="button"
              disabled={isIssuingPaper || !canOpenDigitalInput}
              onClick={() => selectedTarget && onOpenDigitalInput(selectedTarget, selectedResourceCd)}
              className={clsx(
                'rounded-md px-4 py-3 text-left text-sm font-semibold transition-colors',
                canOpenDigitalInput
                  ? kioskButtonPrimaryClassName
                  : clsx(kioskButtonSecondaryClassName, 'cursor-not-allowed opacity-40')
              )}
            >
              デジタル入力
            </button>
            <button
              type="button"
              disabled={isIssuingPaper || !canOpenPaperPrint}
              onClick={() => selectedTarget && onOpenPaperPrint(selectedTarget, selectedResourceCd)}
              className={clsx(
                'rounded-md px-4 py-3 text-left text-sm font-semibold transition-colors',
                canOpenPaperPrint
                  ? kioskButtonPrimaryClassName
                  : clsx(kioskButtonSecondaryClassName, 'cursor-not-allowed opacity-40')
              )}
            >
              帳票紙印刷
            </button>
          </div>

          <div className="flex justify-end border-t border-white/15 pt-3">
            <button
              type="button"
              disabled={isIssuingPaper}
              onClick={onClose}
              className={clsx(kioskButtonSecondaryClassName, 'px-3 py-2 text-xs')}
            >
              閉じる
            </button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
