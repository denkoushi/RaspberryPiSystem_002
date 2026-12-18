/** Whether an Esc press is left for the board itself: dialogs and board popovers close first, and a handled key is ignored. */
export function isPlanningBoardEscape(event: KeyboardEvent): boolean {
  return event.key === 'Escape' && !event.defaultPrevented
    && !document.querySelector('[role="dialog"], [data-planning-board-popover], [data-forward-queue]');
}
