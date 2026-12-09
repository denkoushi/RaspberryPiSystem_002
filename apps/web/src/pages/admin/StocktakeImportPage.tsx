import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { deleteStocktakeTargets, importStocktakeCsv, stocktakeErrorMessage, stocktakeTargetsQuery } from '../../api/domains/stocktake';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Dialog } from '../../components/ui/Dialog';
import { useAuth } from '../../contexts/AuthContext';

export function StocktakeImportPage() {
  const { user } = useAuth();
  const client = useQueryClient();
  const [file, setFile] = useState<File>();
  const [confirm, setConfirm] = useState(false);
  const refresh = () => client.invalidateQueries({ queryKey: stocktakeTargetsQuery.queryKey });
  const upload = useMutation({ mutationFn: importStocktakeCsv, onSuccess: refresh });
  const remove = useMutation({
    mutationFn: deleteStocktakeTargets,
    onSuccess: () => { setConfirm(false); upload.reset(); return refresh(); }
  });
  const pending = upload.isPending || remove.isPending;

  if (user?.role !== 'ADMIN') return <Card title="棚卸"><p>操作権限がありません</p></Card>;

  return <Card title="棚卸">
    <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
      event.preventDefault();
      if (file && !pending) { remove.reset(); upload.mutate(file); }
    }}>
      <label className="flex flex-col gap-1 font-semibold">
        CSV・Excel
        <input type="file" accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={pending}
          onChange={event => setFile(event.target.files?.[0])} className="max-w-full font-normal" />
      </label>
      <Button type="submit" disabled={!file || pending} busy={upload.isPending}>取り込む</Button>
      <Button type="button" variant="danger" disabled={pending} onClick={() => { remove.reset(); setConfirm(true); }}>全件削除</Button>
    </form>
    {upload.isError && <p role="alert" className="mt-3 text-red-700">{stocktakeErrorMessage(upload.error, '取り込みに失敗しました')}</p>}
    {upload.data && <div className="mt-3 space-y-2">
      <p role="status">{upload.data.sheetName && <>{upload.data.sheetName}{'\u3000'}</>}追加 {upload.data.added}件{'\u3000'}更新 {upload.data.updated}件{'\u3000'}エラー {upload.data.errors.length}行</p>
      {upload.data.errors.length > 0 && <ul className="list-disc space-y-1 pl-5 text-red-700">
        {upload.data.errors.map(({ line, reason }) => <li key={line}>{line}行目{'\u3000'}{reason}</li>)}
      </ul>}
    </div>}
    {remove.data && <p role="status" className="mt-3">削除 {remove.data.deleted}件{'\u3000'}対象解除 {remove.data.unlisted}件</p>}
    <Dialog isOpen={confirm} onClose={() => { if (!remove.isPending) setConfirm(false); }} title="全件削除">
      <p>対象リストを削除しますか。棚・個数・写真・票がある記録は残ります。</p>
      {remove.isError && <p role="alert" className="mt-3 text-red-700">{stocktakeErrorMessage(remove.error, '削除に失敗しました')}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <Button type="button" variant="ghost" disabled={remove.isPending} onClick={() => setConfirm(false)}>やめる</Button>
        <Button type="button" variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>全件削除</Button>
      </div>
    </Dialog>
  </Card>;
}
