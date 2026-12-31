import { useEffect } from 'react';

export function usePlanningBoardChainPartChange(fseiban: string | null, onChange?: (fseiban: string | null) => void) {
  useEffect(() => { onChange?.(fseiban); }, [fseiban, onChange]);
  useEffect(() => () => { onChange?.(null); }, [onChange]);
}

export function usePlanningBoardChainVisibility(show: boolean, setPart: (key: string | null) => void, setItem: (id: string | null) => void) {
  useEffect(() => { if (!show) { setPart(null); setItem(null); } }, [show, setPart, setItem]);
}

/** Holds a mark in `opened` while the user has `key` open; a new key counts as a new opening. */
export function usePlanningBoardOpened(opened: Set<object> | undefined, key: string | null) {
  useEffect(() => {
    if (!opened || key === null) return;
    const mark = {};
    opened.add(mark);
    return () => { opened.delete(mark); };
  }, [opened, key]);
}
