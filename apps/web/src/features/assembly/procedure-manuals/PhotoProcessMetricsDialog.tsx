import { useQuery } from '@tanstack/react-query';

import { getPhotoProcessMetrics } from '../../../api/domains/assembly/photo-process-annotations';
import { Dialog } from '../../../components/ui/Dialog';
import { readAssemblyApiErrorMessage } from '../assemblyUiHelpers';

const percent = new Intl.NumberFormat('ja-JP', { style: 'percent', maximumFractionDigits: 1 });
const formatRate = (value: number | null) => value === null ? '—' : percent.format(value);

export function PhotoProcessMetricsDialog({ onClose }: { onClose: () => void }) {
  const metrics = useQuery({
    queryKey: ['assembly', 'photo-process-metrics'],
    queryFn: ({ signal }) => getPhotoProcessMetrics(signal),
  });
  const snapshot = metrics.data?.latestSnapshot;

  return (
    <Dialog isOpen onClose={onClose} ariaLabel="集計" size="full" className="photo-process photo-process-dialog"
      overlayClassName="!items-center">
      <header className="photo-process-dialog-header">
        <h2>集計</h2>
        <button type="button" onClick={onClose}>閉じる</button>
      </header>
      <div className="space-y-4 overflow-x-auto p-4 text-sm">
        {metrics.isPending && <p role="status">読込中…</p>}
        {metrics.isError && <p role="alert">{readAssemblyApiErrorMessage(metrics.error, '集計を取得できませんでした')}</p>}
        {metrics.data && <>
          <table aria-label="週次集計" className="w-full tabular-nums [&_td]:px-1 [&_td]:text-right [&_th]:px-1 [&_tr]:border-b [&_tr]:border-current/20">
            <thead><tr>
              <th scope="col">週の開始</th>
              <th scope="col">確定</th>
              <th scope="col">中央値（秒）</th>
              <th scope="col">AI案あり</th>
              <th scope="col">直さず使用</th>
              <th scope="col">文を除き直さず使用</th>
            </tr></thead>
            <tbody>
              {metrics.data.weeks.map((week) => <tr key={week.weekStart}>
                <th scope="row" className="whitespace-nowrap">{week.weekStart}</th>
                <td>{week.confirmations || '—'}</td>
                <td>{week.medianElapsedSeconds ?? '—'}</td>
                <td>{week.confirmations ? week.assistedConfirmations : '—'}</td>
                <td>{formatRate(week.keptRate)}</td>
                <td>{formatRate(week.keptIgnoringTextRate)}</td>
              </tr>)}
            </tbody>
          </table>
          <table aria-label="最新の学習集計" className="w-full text-left tabular-nums [&_th]:pr-3">
            <caption className="text-left font-bold">最新の学習集計{snapshot && `（${snapshot.date}）`}</caption>
            <tbody>
              <tr><th scope="row">バッジの直し</th><td>{snapshot?.corrections.badgeEdits ?? '—'}</td></tr>
              <tr><th scope="row">欄の直し</th><td>{snapshot?.corrections.valueEdits ?? '—'}</td></tr>
              <tr><th scope="row">文の直し</th><td>{snapshot?.corrections.textEdits ?? '—'}</td></tr>
              <tr><th scope="row">例の採否</th><td>{snapshot?.adopted == null ? '—' : snapshot.adopted ? '採用' : '見送り'}</td></tr>
              <tr><th scope="row">文書で消された写真</th><td>{snapshot?.documentEdits.removedPhotos ?? '—'}</td></tr>
              <tr><th scope="row">文書で直された文</th><td>{snapshot?.documentEdits.editedTexts ?? '—'}</td></tr>
              <tr><th scope="row">文書に足された写真</th><td>{snapshot?.documentEdits.addedPhotos ?? '—'}</td></tr>
            </tbody>
          </table>
        </>}
      </div>
    </Dialog>
  );
}
