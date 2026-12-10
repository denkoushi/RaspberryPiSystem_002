/**
 * Runs tasks one at a time in call order. A failed task does not stop the ones after it.
 */
export function createSerialQueue() {
  let tail: Promise<void> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const result = tail.then(task, task);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}
