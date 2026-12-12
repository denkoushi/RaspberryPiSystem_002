/**
 * promise の完了か timeoutMs の経過の早いほうで解決する。時間切れのときは onTimeout を返す。
 * promise が reject したときはそのまま reject する。タイマーは必ず片付ける。
 */
export async function raceWithTimeout<T, F>(promise: Promise<T>, timeoutMs: number, onTimeout: F): Promise<T | F> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<F>((resolve) => { timer = setTimeout(() => resolve(onTimeout), timeoutMs); })
    ]);
  } finally {
    clearTimeout(timer);
  }
}
