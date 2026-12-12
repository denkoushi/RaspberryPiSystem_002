export const DAYS_OF_WEEK = [
  { value: 0, label: '日' },
  { value: 1, label: '月' },
  { value: 2, label: '火' },
  { value: 3, label: '水' },
  { value: 4, label: '木' },
  { value: 5, label: '金' },
  { value: 6, label: '土' }
];

export const MIN_INTERVAL_MINUTES = 5;
export const INTERVAL_PRESETS = [5, 10, 15, 30, 60];

export type ScheduleMode = 'timeOfDay' | 'intervalMinutes' | 'custom';

export type ParsedCronSchedule = {
  mode: ScheduleMode;
  time: string;
  daysOfWeek: number[];
  intervalMinutes?: number;
  /**
   * intervalMinutes モードで「開始分」を保持する。
   * - `* /10 * * * *` のような純粋な間隔指定は `0`（アスタリスクとスラッシュの並びはブロックコメント終端と衝突し得るため、表記を分離）
   * - `15,25,35,45,55 * * * *` のような分リストは `15`（先頭分）
   */
  offsetMinutes?: number;
  isEditable: boolean;
  reason?: string;
};

function parseDaysOfWeek(dayOfWeek: string): number[] | null {
  if (dayOfWeek === '*') {
    return [];
  }

  const dayParts = dayOfWeek.split(',');
  const parsed = dayParts
    .map((d) => parseInt(d.trim(), 10))
    .filter((d) => !isNaN(d) && d >= 0 && d <= 6);
  if (parsed.length !== dayParts.length) {
    return null;
  }

  return parsed;
}

/**
 * cron形式のスケジュールをUI形式に変換
 * cron形式: "分 時 日 月 曜日"
 */
export function parseCronSchedule(cronSchedule?: string): ParsedCronSchedule {
  if (!cronSchedule || !cronSchedule.trim()) {
    return { mode: 'timeOfDay', time: '02:00', daysOfWeek: [], isEditable: true };
  }

  const parts = cronSchedule.trim().split(/\s+/);
  if (parts.length !== 5) {
    return {
      mode: 'custom',
      time: '02:00',
      daysOfWeek: [],
      isEditable: false,
      reason: 'cron形式が標準の5要素ではありません'
    };
  }

  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
  if (dayOfMonth !== '*' || month !== '*') {
    return {
      mode: 'custom',
      time: '02:00',
      daysOfWeek: [],
      isEditable: false,
      reason: '日/月指定を含むcronはUI編集対象外です'
    };
  }

  const daysOfWeek = parseDaysOfWeek(dayOfWeek);
  if (!daysOfWeek) {
    return {
      mode: 'custom',
      time: '02:00',
      daysOfWeek: [],
      isEditable: false,
      reason: '曜日指定が解析できません'
    };
  }

  if (minute.startsWith('*/') && hour === '*') {
    const intervalMinutes = parseInt(minute.slice(2), 10);
    if (!Number.isInteger(intervalMinutes) || intervalMinutes <= 0) {
      return {
        mode: 'custom',
        time: '02:00',
        daysOfWeek: [],
        isEditable: false,
        reason: '間隔指定が解析できません'
      };
    }
    return {
      mode: 'intervalMinutes',
      time: '02:00',
      daysOfWeek,
      intervalMinutes,
      offsetMinutes: 0,
      isEditable: true
    };
  }

  // 毎時（固定分・時はワイルドカード）: "0 * * * *"
  if (hour === '*' && !minute.includes(',') && !minute.includes('/') && !minute.includes('-')) {
    const minuteNum = parseInt(minute, 10);
    if (Number.isInteger(minuteNum) && minuteNum >= 0 && minuteNum < 60) {
      return {
        mode: 'intervalMinutes',
        time: '02:00',
        daysOfWeek,
        intervalMinutes: 60,
        offsetMinutes: minuteNum,
        isEditable: true
      };
    }
  }

  // 分のリスト形式（カンマ区切り）を検出: "15,25,35,45,55"
  if (minute.includes(',') && hour === '*') {
    const minuteList = minute.split(',').map(m => parseInt(m.trim(), 10)).filter(m => !isNaN(m) && m >= 0 && m < 60);
    if (minuteList.length > 0) {
      // 規則的な間隔（10分間隔など）を検出
      const sortedMinutes = [...minuteList].sort((a, b) => a - b);
      const intervals: number[] = [];
      for (let i = 1; i < sortedMinutes.length; i++) {
        intervals.push(sortedMinutes[i] - sortedMinutes[i - 1]);
      }
      // すべての間隔が同じ場合、intervalMinutesモードとして扱う
      if (intervals.length > 0 && intervals.every(iv => iv === intervals[0])) {
        const intervalMinutes = intervals[0];
        if (intervalMinutes >= MIN_INTERVAL_MINUTES) {
          return {
            mode: 'intervalMinutes',
            time: '02:00',
            daysOfWeek,
            intervalMinutes,
            offsetMinutes: sortedMinutes[0],
            isEditable: true
          };
        }
      }
      // 規則的でない場合は、最初の分を時刻として扱う（表示用）
      const firstMinute = sortedMinutes[0];
      return {
        mode: 'custom',
        time: `00:${firstMinute.toString().padStart(2, '0')}`,
        daysOfWeek,
        isEditable: false,
        reason: `分のリスト形式（${minute}）は編集できません。間隔指定モードで再設定してください。`
      };
    }
  }

  const hourNum = parseInt(hour, 10);
  const minuteNum = parseInt(minute, 10);
  if (!Number.isInteger(hourNum) || !Number.isInteger(minuteNum)) {
    return {
      mode: 'custom',
      time: '02:00',
      daysOfWeek: [],
      isEditable: false,
      reason: '時刻指定が解析できません'
    };
  }

  const time = `${hourNum.toString().padStart(2, '0')}:${minuteNum.toString().padStart(2, '0')}`;
  return {
    mode: 'timeOfDay',
    time,
    daysOfWeek,
    isEditable: true
  };
}

/**
 * UI形式からcron形式のスケジュールに変換
 * UI形式: { time: "04:00", daysOfWeek: [1,3,5] }
 * cron形式: "0 4 * * 1,3,5"
 */
export function formatCronSchedule(time: string, daysOfWeek: number[]): string {
  const [hour, minute] = time.split(':');
  const hourNum = parseInt(hour || '2', 10);
  const minuteNum = parseInt(minute || '0', 10);

  const dayOfWeekStr = daysOfWeek.length === 0 ? '*' : daysOfWeek.sort((a, b) => a - b).join(',');
  return `${minuteNum} ${hourNum} * * ${dayOfWeekStr}`;
}

/**
 * UI形式（間隔）からcron形式に変換
 * intervalMinutes: 5 -> "* /5 * * * *"
 */
export function formatIntervalCronSchedule(intervalMinutes: number, daysOfWeek: number[]): string {
  const dayOfWeekStr = daysOfWeek.length === 0 ? '*' : daysOfWeek.sort((a, b) => a - b).join(',');
  return `*/${intervalMinutes} * * * ${dayOfWeekStr}`;
}

/** 1時間の中で、開始分から間隔ごとに分を並べる */
export function minutesFromInterval(interval: number, start: number): number[] {
  const minutes: number[] = [];
  for (let m = start; m < 60; m += interval) minutes.push(m);
  return minutes;
}

/**
 * UI形式（間隔+開始分）からcron形式に変換
 *
 * - offsetMinutes=0 の場合は `* /N` を使う（従来互換。アスタリスクとスラッシュの並びはブロックコメント終端と衝突し得るため、表記を分離）
 * - offsetMinutes>0 の場合は `15,25,35,45,55 * * * *` のような分リストで表現する
 *
 * NOTE:
 * - 分リストは「同時発火を避けるためのオフセット保持」が目的
 * - バックエンドは node-cron で minute list を受け付ける前提
 */
export function formatOffsetIntervalCronSchedule(
  intervalMinutes: number,
  offsetMinutes: number,
  daysOfWeek: number[]
): string {
  const dayOfWeekStr = daysOfWeek.length === 0 ? '*' : daysOfWeek.sort((a, b) => a - b).join(',');
  const interval = Math.max(1, Math.floor(intervalMinutes));
  const offset = ((Math.floor(offsetMinutes) % 60) + 60) % 60;

  if (offset === 0) {
    return `*/${interval} * * * ${dayOfWeekStr}`;
  }

  const minuteField = minutesFromInterval(interval, offset).join(',');
  return `${minuteField} * * * ${dayOfWeekStr}`;
}

/**
 * cron形式のスケジュールを人間が読みやすい形式に変換
 */
export function formatScheduleForDisplay(cronSchedule: string): string {
  const parsed = parseCronSchedule(cronSchedule);
  const { time, daysOfWeek, mode, intervalMinutes, offsetMinutes } = parsed;

  if (mode === 'intervalMinutes' && intervalMinutes) {
    // minute field が分リストの場合は、オフセット情報が重要なので併記する
    const parts = cronSchedule.trim().split(/\s+/);
    const minuteField = parts.length === 5 ? parts[0] : '';
    const hasMinuteList = minuteField.includes(',');
    const minuteListLabel = (() => {
      if (!hasMinuteList) return null;
      const list = minuteField
        .split(',')
        .map((m) => parseInt(m.trim(), 10))
        .filter((m) => Number.isInteger(m) && m >= 0 && m < 60)
        .sort((a, b) => a - b);
      if (list.length === 0) return null;
      const minuteStr = list.map((m) => m.toString().padStart(2, '0')).join('、');
      return minuteStr;
    })();

    const dayLabels = daysOfWeek
      .sort((a, b) => a - b)
      .map((d) => DAYS_OF_WEEK.find((day) => day.value === d)?.label)
      .filter(Boolean)
      .join('、');
    if (daysOfWeek.length === 0) {
      if (minuteListLabel) {
        return `毎日${intervalMinutes}分ごと（${minuteListLabel}分）`;
      }
      if (offsetMinutes && offsetMinutes > 0) {
        return `毎日${intervalMinutes}分ごと（${offsetMinutes.toString().padStart(2, '0')}分開始）`;
      }
      return `毎日${intervalMinutes}分ごと`;
    }
    if (minuteListLabel) {
      return `毎週${dayLabels}の${intervalMinutes}分ごと（${minuteListLabel}分）`;
    }
    if (offsetMinutes && offsetMinutes > 0) {
      return `毎週${dayLabels}の${intervalMinutes}分ごと（${offsetMinutes.toString().padStart(2, '0')}分開始）`;
    }
    return `毎週${dayLabels}の${intervalMinutes}分ごと`;
  }

  if (mode === 'custom') {
    // 分のリスト形式（カンマ区切り）を読みやすく表示
    const parts = cronSchedule.trim().split(/\s+/);
    if (parts.length === 5) {
      const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
      if (minute.includes(',') && hour === '*' && dayOfMonth === '*' && month === '*') {
        const minuteList = minute.split(',').map(m => parseInt(m.trim(), 10)).filter(m => !isNaN(m) && m >= 0 && m < 60).sort((a, b) => a - b);
        if (minuteList.length > 0) {
          const minuteStr = minuteList.map(m => m.toString().padStart(2, '0')).join('、');
          const parsedDaysOfWeek = parseDaysOfWeek(dayOfWeek);
          if (parsedDaysOfWeek !== null) {
            const dayLabels = parsedDaysOfWeek
              .sort((a, b) => a - b)
              .map((d) => DAYS_OF_WEEK.find((day) => day.value === d)?.label)
              .filter(Boolean)
              .join('、');
            if (parsedDaysOfWeek.length === 0) {
              return `毎日 ${minuteStr}分`;
            }
            return `毎週${dayLabels}の ${minuteStr}分`;
          }
        }
      }
    }
    return `cron: ${cronSchedule}`;
  }

  const [hour, minute] = time.split(':');
  const hourNum = parseInt(hour || '0', 10);
  const minuteNum = parseInt(minute || '0', 10);

  let timeStr: string;
  if (hourNum === 0) {
    timeStr = minuteNum === 0 ? '午前0時' : `午前0時${minuteNum}分`;
  } else if (hourNum < 12) {
    timeStr = minuteNum === 0 ? `午前${hourNum}時` : `午前${hourNum}時${minuteNum}分`;
  } else if (hourNum === 12) {
    timeStr = minuteNum === 0 ? '午後12時' : `午後12時${minuteNum}分`;
  } else {
    const pmHour = hourNum - 12;
    timeStr = minuteNum === 0 ? `午後${pmHour}時` : `午後${pmHour}時${minuteNum}分`;
  }

  if (daysOfWeek.length === 0) {
    return `毎日${timeStr}`;
  }

  const dayLabels = daysOfWeek
    .sort((a, b) => a - b)
    .map((d) => DAYS_OF_WEEK.find((day) => day.value === d)?.label)
    .filter(Boolean)
    .join('、');

  return `毎週${dayLabels}の${timeStr}`;
}
