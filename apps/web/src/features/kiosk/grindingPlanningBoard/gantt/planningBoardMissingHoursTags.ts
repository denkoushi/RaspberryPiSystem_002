import { ganttBarGeometry, hasMountMark } from './planningBoardGanttGeometry';
import { isMissingHoursMark } from './planningBoardMissingHoursMarks';

import type { GanttBar } from './planningBoardGanttLayout';

/** The room one triangle or star takes. */
export const MISSING_HOURS_ICON_WIDTH = 17;

export function missingHoursTags(bars: readonly GanttBar[], start: number, dayWidth: number, width: number,
  textScale: number, folded: boolean, triangle: (id: string) => boolean, lateStars: ReadonlySet<string>) {
  const marks = bars.filter(isMissingHoursMark).sort((a, b) => a.start - b.start);
  type Icon = { bar: typeof marks[number]; star: boolean };
  type Tag = { left: number; width: number; text: string; marks: typeof marks; icons: Icon[]; count: number };
  const tags: Tag[] = [];
  if (!marks.length) return tags;
  const obstacles: { left: number; right: number }[] = [];
  for (const bar of bars) {
    if (isMissingHoursMark(bar)) continue;
    if (triangle(bar.item.itemId)) {
      const rect = ganttBarGeometry(bar, start, dayWidth, true, false, folded);
      if (rect) obstacles.push({ left: rect.left, right: rect.left + MISSING_HOURS_ICON_WIDTH });
    }
    if (hasMountMark(bar)) {
      const rect = ganttBarGeometry(bar, start, dayWidth, true, true, folded);
      if (!rect) continue;
      const right = rect.left + rect.width;
      const number = bar.item.mountedPalletNo;
      obstacles.push({ left: right - (number == null ? 16 : Math.max(24, String(number).length * 11 + 8)), right });
    }
  }
  obstacles.sort((a, b) => a.left - b.left);
  const place = (members: typeof marks): Tag => {
    const count = members.length;
    const orders = [...new Set(members.map(bar => bar.item.processOrder))];
    const text = orders.join('・') + ' 標準工数入力忘れ' + (count > 1 ? ' ×' + count : '');
    const icons: Icon[] = [];
    for (const bar of members) {
      if (triangle(bar.item.itemId)) icons.push({ bar, star: false });
      if (lateStars.has(bar.item.itemId)) icons.push({ bar, star: true });
    }
    const iconWidth = icons.length * MISSING_HOURS_ICON_WIDTH;
    const labelWidth = Math.ceil([...text].reduce((sum, c) => sum + (c.charCodeAt(0) < 128 ? 7.5 : 11.5), 0) * textScale) + 8;
    let left = Math.max(0, (members[0]!.start - start) * dayWidth);
    for (const block of obstacles) {
      if (block.left >= left + iconWidth + labelWidth) break;
      if (block.right > left) left = block.right;
    }
    const edge = Math.max(0, width - iconWidth - labelWidth);
    if (left > edge) {
      // Pulled back from the right edge: step left past the marks it would cover, if there is room.
      left = edge;
      for (const block of [...obstacles].reverse()) {
        if (block.left < left + iconWidth + labelWidth && block.right > left) left = block.left - iconWidth - labelWidth;
      }
      if (left < 0) left = edge;
    }
    return { marks: members, count, icons, text, width: labelWidth, left: left + iconWidth };
  };
  for (const mark of marks) {
    let tag = place([mark]);
    // Clamping a wider merged label at the right edge can reach a second neighbour.
    while (tags.length) {
      const previous = tags.at(-1)!;
      const right = previous.left + previous.width;
      if ((tag.marks[0]!.start - start) * dayWidth >= right && tag.left - tag.icons.length * MISSING_HOURS_ICON_WIDTH >= right) break;
      tags.pop();
      tag = place(previous.marks.concat(tag.marks));
    }
    tags.push(tag);
  }
  return tags;
}
