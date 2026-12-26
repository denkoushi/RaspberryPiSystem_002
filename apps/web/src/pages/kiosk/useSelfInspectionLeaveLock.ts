import { useEffect, useState } from 'react';

export const SELF_INSPECTION_LEAVE_LOCK_MS = 5000;

/** 保存が終わるまで一覧へ移らせない。通信が切れても閉じ込めないよう、5秒たったら移れる。 */
export function useSelfInspectionLeaveLock(isSavingEntry: boolean): boolean {
  const [released, setReleased] = useState(false);
  useEffect(() => {
    if (!isSavingEntry) return;
    const timer = window.setTimeout(() => setReleased(true), SELF_INSPECTION_LEAVE_LOCK_MS);
    return () => {
      window.clearTimeout(timer);
      setReleased(false);
    };
  }, [isSavingEntry]);
  return isSavingEntry && !released;
}
