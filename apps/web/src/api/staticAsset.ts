/** 同じ配信元の静的ファイル(ビルドに含めた wasm ローダーなど)を文字列で読む。Worker からも使う。 */
export async function readStaticText(url: string, errorMessage?: (status: number) => string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(errorMessage?.(response.status) ?? `static asset ${response.status}: ${url}`);
  return response.text();
}
