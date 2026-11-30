import { usePersistedPlanningBoardFlag } from './usePersistedPlanningBoardFlag';

export const PIECE_LINKS_STORAGE_KEY = 'kiosk-planning-board-piece-links';
const FLAG = { storageKey: PIECE_LINKS_STORAGE_KEY, changeEvent: 'planning-board-piece-links-change', defaultValue: true };

export function usePersistedPlanningBoardPieceLinks() {
  const [pieceLinks, changePieceLinks] = usePersistedPlanningBoardFlag(FLAG);
  return { pieceLinks, changePieceLinks };
}
