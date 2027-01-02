/**
 * 検査の列には pdftoppm が無いので、PDF のページ画像化だけを「1ページの画像を置く」代役にする。
 * 点検が見るのは保存の操作で、画像の中身は見ない。戻り値で PATH を元へ戻す。
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export async function useFakePdftoppm(): Promise<() => Promise<void>> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opseq-pdftoppm-'));
  await fs.writeFile(path.join(dir, 'pdftoppm'), '#!/bin/sh\nfor last; do :; done\nprintf page > "$last-1.jpg"\n', { mode: 0o755 });
  const original = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${original ?? ''}`;
  return async () => {
    process.env.PATH = original;
    await fs.rm(dir, { recursive: true, force: true });
  };
}
