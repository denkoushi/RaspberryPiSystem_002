import { Dialog } from '../../../components/ui/Dialog';
import {
  kioskButtonPrimaryClassName,
  kioskButtonSecondaryClassName,
  kioskPanelClassName
} from '../../../features/kiosk/kioskTheme';

import {
  inspectionDrawingKioskDialogClassName,
  inspectionDrawingKioskDialogTitleClassName
} from './inspectionDrawingKioskUi';

import type { KioskInspectionDrawingTemplateSummaryDto } from '../types';

type Props = {
  isOpen: boolean;
  templateName: string;
  templates: KioskInspectionDrawingTemplateSummaryDto[];
  onClose: () => void;
  onOpen: (template: KioskInspectionDrawingTemplateSummaryDto) => void;
};

export function InspectionDrawingTemplateHistoryDialog({
  isOpen,
  templateName,
  templates,
  onClose,
  onOpen
}: Props) {
  // 資源をまとめた図面は、同じ版の行が資源の数だけ並ぶ
  const showResource = new Set(templates.map((template) => template.resourceCd)).size > 1;
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="履歴"
      description={`${templateName} の版一覧`}
      size="lg"
      className={inspectionDrawingKioskDialogClassName}
      titleClassName={inspectionDrawingKioskDialogTitleClassName}
    >
      <div className="mt-3 grid gap-2">
        {templates.map((template) => (
          <div
            key={template.id}
            className={`flex flex-wrap items-center justify-between gap-2 p-3 ${kioskPanelClassName}`}
          >
            <div className="min-w-0">
              <p className="font-semibold text-white">
                v{template.version} {template.isActive ? '有効' : '履歴'}{showResource ? ` ${template.resourceCd}` : ''}
              </p>
              <p className="text-sm text-white/60">
                {template.itemCount} 点 / {template.visualTemplate?.name ?? '図面未設定'}
              </p>
            </div>
            <button
              type="button"
              className={template.isActive ? kioskButtonPrimaryClassName : kioskButtonSecondaryClassName}
              onClick={() => onOpen(template)}
            >
              {template.isActive ? '編集' : '表示'}
            </button>
          </div>
        ))}
      </div>
    </Dialog>
  );
}
