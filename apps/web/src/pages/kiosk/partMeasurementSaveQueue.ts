/** 同じ表への保存を順番に送る。前の保存が失敗しても次は送る。 */
export function enqueueKeyedSave<T>(queue: Map<string, Promise<void>>, id: string, save: () => Promise<T>): Promise<T> {
  const result = (queue.get(id) ?? Promise.resolve()).then(save);
  const settled = result.then(() => {}, () => {}).finally(() => {
    if (queue.get(id) === settled) queue.delete(id);
  });
  queue.set(id, settled);
  return result;
}
