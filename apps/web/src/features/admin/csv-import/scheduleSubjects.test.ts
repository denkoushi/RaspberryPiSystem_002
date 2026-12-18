import { PRODUCTION_SCHEDULE_FKOBAINO_DASHBOARD_ID } from '@raspi-system/shared-types';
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

const dashboards = [{ id: 'd1', gmailSubjectPattern: '部品納期個数' }];

describe('scheduleGmailSubjects', () => {
  it('csvDashboards は件名パターンの後にダッシュボードの件名を並べ、無効なパターンと重複は省く', () => {
    const subjects = scheduleGmailSubjects(
      { provider: 'gmail', targets: [{ type: 'csvDashboards', source: 'd1' }] },
      {
        patterns: [
          pattern({ dashboardId: 'd1', pattern: '部品納期個数_仙台' }),
          pattern({ dashboardId: 'd1', pattern: '止めた件名', enabled: false }),
          pattern({ dashboardId: 'd2', pattern: '別のダッシュボード' }),
          pattern({ dashboardId: 'd1', pattern: ' 部品納期個数 ' })
        ],
        dashboards
      }
    );
    expect(subjects).toEqual(['部品納期個数_仙台', '部品納期個数']);
  });

  it('一覧に無い（無効な）ダッシュボードは件名パターンも出さない', () => {
    expect(
      scheduleGmailSubjects(
        { provider: 'gmail', targets: [{ type: 'csvDashboards', source: 'off' }] },
        { patterns: [pattern({ dashboardId: 'off', pattern: '止めたダッシュボード' })], dashboards: [] }
      )
    ).toEqual([]);
  });

  it('固定のダッシュボードは件名を書き換えられていても固定の件名を出す', () => {
    expect(
      scheduleGmailSubjects(
        { provider: 'gmail', targets: [{ type: 'csvDashboards', source: PRODUCTION_SCHEDULE_FKOBAINO_DASHBOARD_ID }] },
        { patterns: [], dashboards: [{ id: PRODUCTION_SCHEDULE_FKOBAINO_DASHBOARD_ID, gmailSubjectPattern: '書き換えた件名' }] }
      )
    ).toEqual(['FKOBAINO']);
  });

  it('固定のダッシュボードは一覧に無くても（無効でも）件名パターンと固定の件名を出す', () => {
    expect(
      scheduleGmailSubjects(
        { provider: 'gmail', targets: [{ type: 'csvDashboards', source: PRODUCTION_SCHEDULE_FKOBAINO_DASHBOARD_ID }] },
        {
          patterns: [pattern({ dashboardId: PRODUCTION_SCHEDULE_FKOBAINO_DASHBOARD_ID, pattern: 'FKOBAINO_仙台' })],
          dashboards: []
        }
      )
    ).toEqual(['FKOBAINO_仙台', 'FKOBAINO']);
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
        { patterns: [], dashboards: [] }
      )
    ).toEqual(['[ItemlistRaspi-photo]', '[ItemlistRaspi-photo-sendai]', 'AirGridFlexSignal', '[Procedure-material]', 'ProcedureMaterial']);
  });

  it('取得手段が Gmail でなければ何も出さない。スケジュールに無いときは全体設定で決める', () => {
    const targets = [
      { type: 'csvDashboards' as const, source: 'd1' },
      { type: 'itemInventoryGmail' as const, source: '[ItemlistRaspi-photo]' },
      { type: 'employees' as const, source: '従業員' }
    ];
    const sources = { patterns: [], dashboards, configs: [] };
    expect(scheduleGmailSubjects({ provider: undefined, targets }, { ...sources, defaultProvider: 'gmail' })).toEqual([
      '部品納期個数',
      '[ItemlistRaspi-photo]',
      '[ItemlistRaspi-photo-sendai]',
      '従業員'
    ]);
    expect(scheduleGmailSubjects({ provider: undefined, targets }, { ...sources, defaultProvider: 'dropbox' })).toEqual([]);
    expect(scheduleGmailSubjects({ provider: undefined, targets }, sources)).toEqual([]);
    expect(scheduleGmailSubjects({ provider: 'dropbox', targets }, { ...sources, defaultProvider: 'gmail' })).toEqual([]);
  });

  it('マスタ系は同じ種別の最初の対象だけを使い、自動取込を禁止した種別は出さない', () => {
    const patterns = [pattern({ importType: 'employees', pattern: '従業員マスタ' })];
    expect(
      scheduleGmailSubjects(
        {
          provider: 'gmail',
          targets: [
            { type: 'employees', source: '従業員A' },
            { type: 'employees', source: '従業員B' },
            { type: 'items', source: '工具' }
          ]
        },
        {
          patterns,
          dashboards: [],
          configs: [
            { importType: 'items', enabled: true, allowedScheduledImport: false },
            { importType: 'employees', enabled: false, allowedScheduledImport: false }
          ]
        }
      )
    ).toEqual(['従業員マスタ', '従業員A']);
  });

  it('取込設定が読めていない間はマスタ系の件名を出さない', () => {
    expect(
      scheduleGmailSubjects(
        { provider: 'gmail', targets: [{ type: 'employees', source: '従業員' }, { type: 'machineSignalGmail', source: 'AirGridFlexSignal' }] },
        { patterns: [], dashboards: [], configs: undefined }
      )
    ).toEqual(['AirGridFlexSignal']);
  });

  it('固定の一覧に無い名前は継承したプロパティを拾わない', () => {
    expect(
      scheduleGmailSubjects(
        { provider: 'gmail', targets: [{ type: 'csvDashboards', source: 'constructor' }] },
        { patterns: [], dashboards: [] }
      )
    ).toEqual([]);
  });
});
