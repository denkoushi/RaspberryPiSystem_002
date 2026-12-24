import { useBackNavigationGuard } from '../../navigation/useBackNavigationGuard';
import {
  DEFAULT_UNSAVED_NAVIGATION_MESSAGE,
  useUnsavedChangesGuard
} from '../../navigation/useUnsavedChangesGuard';

export function useInspectionDrawingUnsavedChangesGuard(shouldBlock: boolean): void {
  useUnsavedChangesGuard(shouldBlock);
  useBackNavigationGuard(shouldBlock, () => window.confirm(DEFAULT_UNSAVED_NAVIGATION_MESSAGE));
}
