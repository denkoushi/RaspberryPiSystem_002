import { describe, expect, it } from 'vitest';

import { scheduleGmailSubjects } from './scheduleSubjects';

import type { CsvImportSubjectPattern } from '../../../api/backup';

const pattern = (overrides: Partial<CsvImportSubjectPattern>): CsvImportSubjectPattern => ({
  id: 'p',
  importType: 'csvDashboards',
  dashboardId: null,
  pattern: '',
  priority: 0,
  enabled: true,
  createdAt: '',
  updatedAt: '',
  ...overrides
});

describe('scheduleGmailSubjects', () => {
  it('csvDashboards は件名パターンの後にダッシュボードの件名を並べ、無効なパターンと重複は省く', () => {
    const subjects = scheduleGmailSubjects(
      { provider: 'gmail', targets: [{ type: 'csvDashboards', source: 'd1' }] },
      [
        pattern({ dashboardId: 'd1', pattern: '部品納期個数_仙台' }),
        pattern({ dashboardId: 'd1', pattern: '止めた件名', enabled: false }),
        pattern({ dashboardId: 'd2', pattern: '別のダッシュボード' }),
        pattern({ dashboardId: 'd1', pattern: '部品納期個数' })
      ],
      [{ id: 'd1', gmailSubjectPattern: '部品納期個数' }]
    );
    expect(subjects).toEqual(['部品納期個数_仙台', '部品納期個数']);
  });

  it('一覧に無い（無効な）ダッシュボードは件名パターンも出さない', () => {
    expect(
      scheduleGmailSubjects(
        { provider: 'gmail', targets: [{ type: 'csvDashboards', source: 'off' }] },
        [pattern({ dashboardId: 'off', pattern: '止めたダッシュボード' })],
        []
      )
    ).toEqual([]);
  });

  it('件名が固定の種別はその件名を出し、件名で絞らない議事録は出さない', () => {
    expect(
      scheduleGmailSubjects(
        {
          provider: 'gmail',
          targets: [
            { type: 'itemInventoryGmail', source: '[ItemlistRaspi-photo]' },
            { type: 'machineSignalGmail', source: 'AirGridFlexSignal' },
            { type: 'procedureMaterialGmail', source: '[Procedure-material]' },
            { type: 'dScheduleMinutesGmail', source: 'D社日程会議議事録' }
          ]
        },
        [],
        []
      )
    ).toEqual(['[ItemlistRaspi-photo]', '[ItemlistRaspi-photo-sendai]', 'AirGridFlexSignal', '[Procedure-material]', 'ProcedureMaterial']);
  });

  it('マスタ系は Gmail のときだけ件名を出し、Dropbox のパスは出さない', () => {
    const patterns = [pattern({ importType: 'employees', pattern: '従業員マスタ' })];
    const targets = [{ type: 'employees' as const, source: '/backups/csv/employees.csv' }];
    expect(scheduleGmailSubjects({ provider: 'dropbox', targets }, patterns, [])).toEqual([]);
    expect(scheduleGmailSubjects({ provider: undefined, targets }, patterns, [])).toEqual([]);
    expect(
      scheduleGmailSubjects({ provider: 'gmail', targets: [{ type: 'employees', source: '従業員' }] }, patterns, [])
    ).toEqual(['従業員マスタ', '従業員']);
  });

  it('スケジュールに取得手段が無いときは全体設定の取得手段で決める', () => {
    const dashboards = [{ id: 'd1', gmailSubjectPattern: '部品納期個数' }];
    const targets = [
      { type: 'csvDashboards' as const, source: 'd1' },
      { type: 'employees' as const, source: '従業員' }
    ];
    expect(scheduleGmailSubjects({ provider: undefined, targets }, [], dashboards, 'gmail')).toEqual(['部品納期個数', '従業員']);
    expect(scheduleGmailSubjects({ provider: undefined, targets }, [], dashboards, 'dropbox')).toEqual([]);
    expect(scheduleGmailSubjects({ provider: 'dropbox', targets }, [], dashboards, 'gmail')).toEqual([]);
  });
});
