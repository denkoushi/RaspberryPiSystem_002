// キオスクの上部通知は aria-live だけで、通常の alert/status には含まれない。
export async function kioskNotices(page) {
  return page.locator('[role=alert], [role=status]').or(page.getByTestId('self-inspection-session-notice')).allInnerTexts();
}

// V5: 通常の保存状態や通信断の「未同期」は、他端末との競合を知らせた証拠にならない。
export const hasConflict = (messages) =>
  messages.some((text) => /他端末で更新されています|他の端末でこの件数が保存されていた|他端末で既に登録された.+と競合しています/.test(text));

export function simultaneousSaveError({ entries, count, kiosk, tablet }) {
  if (count !== 1) return `確定が${count}回(1回のはず)`;
  if (kiosk.value === tablet.value) return '両端末の入力値が同じで保存元を区別できない';
  const stored = entries.find((entry) => entry.i === 1);
  if (stored?.st !== 'CONFIRMED') return '2件目が確定されていない';
  if (stored.v !== kiosk.value && stored.v !== tablet.value) return '2件目の測定値がどちらの入力とも違う';
  const kioskWon = stored.v === kiosk.value;
  if (!hasConflict(kioskWon ? tablet.messages : kiosk.messages)) return '保存できなかった端末に競合の理由が出ない';
  if (hasConflict(kioskWon ? kiosk.messages : tablet.messages)) return '保存できた端末にも競合が出た';
  return null;
}
