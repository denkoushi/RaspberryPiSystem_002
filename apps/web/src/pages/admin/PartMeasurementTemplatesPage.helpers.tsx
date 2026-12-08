import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { selfInspectionModeDisplayLabel } from '../../features/part-measurement/selfInspectionModeDisplayLabel';

import type { PartMeasurementTemplateDto, PartMeasurementTemplateScope } from '../../features/part-measurement/types';

function templateScopeLabel(s: PartMeasurementTemplateScope): string {
  switch (s) {
    case 'three_key':
      return '正本（3要素）';
    case 'fhincd_resource':
      return '候補（2要素）';
    case 'fhinmei_only':
      return '候補（1要素・FHINMEI）';
    default:
      return s;
  }
}

type Props = {
  query: { data?: PartMeasurementTemplateDto[]; isLoading: boolean; isError: boolean };
  showInactive: boolean;
  setShowInactive: (show: boolean) => void;
  editDisabled: boolean;
  activateDisabled: boolean;
  onEdit: (template: PartMeasurementTemplateDto) => void;
  onRetire: (id: string) => void;
  onActivate: (id: string) => void;
};

export function PartMeasurementTemplateList({
  query, showInactive, setShowInactive, editDisabled, activateDisabled, onEdit, onRetire, onActivate
}: Props) {
  return (
    <Card title="登録済みテンプレート">
      <label className="mb-4 flex cursor-pointer items-center gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={showInactive}
          onChange={(e) => setShowInactive(e.target.checked)}
        />
        無効版も表示（有効版の切り替え用）
      </label>
      {query.isLoading ? (
        <p className="text-sm text-slate-600">読み込み中…</p>
      ) : query.isError ? (
        <p className="text-sm text-red-600">取得に失敗しました。</p>
      ) : (
        <ul className="space-y-3">
          {(query.data ?? []).map((t: PartMeasurementTemplateDto) => (
            <li
              key={t.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 p-3"
            >
              <div>
                <p className="font-semibold text-slate-900">
                  {templateScopeLabel(t.templateScope)} · {t.fhincd} / {t.resourceCd} /{' '}
                  {t.processGroup ?? '—'} / v{t.version} {t.isActive ? '（有効）' : ''}
                </p>
                <p className="text-sm text-slate-600">{t.name}</p>
                <p className="text-xs text-slate-600">
                  自主検査:{' '}
                  {selfInspectionModeDisplayLabel(
                    t.selfInspectionMode,
                    t.selfInspectionFixedCount ?? t.selfInspectionSampleSize
                  )}
                </p>
                {t.candidateFhinmei ? (
                  <p className="text-xs text-slate-600">FHINMEI候補: {t.candidateFhinmei}</p>
                ) : null}
                <p className="text-xs text-slate-500">項目数: {t.items.length}</p>
                {t.visualTemplate ? (
                  <p className="text-xs text-slate-500">図面: {t.visualTemplate.name}</p>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-2">
                {t.isActive ? (
                  <>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={editDisabled}
                      onClick={() => onEdit(t)}
                    >
                      編集
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={editDisabled}
                      onClick={() => {
                        if (
                          !window.confirm(
                            '最新の有効版を削除します（論理削除）。旧版は自動では有効になりません。よろしいですか？'
                          )
                        ) {
                          return;
                        }
                        onRetire(t.id);
                      }}
                    >
                      削除
                    </Button>
                  </>
                ) : null}
                {!t.isActive ? (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={activateDisabled}
                    onClick={() => onActivate(t.id)}
                  >
                    有効化
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
