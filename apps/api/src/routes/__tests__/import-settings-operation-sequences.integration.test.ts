/**
 * CSV取り込み・Gmail設定の操作の組み合わせ点検。
 * Gmailの接続設定と認可、予約、件名パターン、列の設定、週次まとめの送り先の保存・変更・削除と、
 * 社員・工具のCSVの取り込み（成功・失敗・同じ物の再取り込み）を混ぜ、毎回の手順のあとに
 * 読み直した内容と独立した模型が一致し、どの応答にも秘密の値が出ないことを確かめる。
 *
 * 流さない操作: Gmail / Dropbox への接続（認可コードの交換と更新は偽物）、予約の実行、from-dropbox の取り込み、
 * 週次まとめの送信、置き換え取り込み（replaceExisting は共用の試験DBを消すため）。
 * 設定は一時フォルダの設定ファイルと試験DBに保存する。
 * 結果の行（OPSEQ_RESULT）は operation-sequence-harness.ts が出す。
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import { expect, vi } from 'vitest';

import { ASSEMBLY_PROCEDURE_GMAIL_SUBJECT } from '../../services/gmail/gmail-subject-reservation.policy.js';
import { FKOJUNST_CSV_IMPORT_SCHEDULE_ID } from '../../services/imports/system-csv-import-schedule-builtin-rows.js';
import { countKnown, defineOperationSequences, pick, type Kind, type Op, type Out, type World } from './operation-sequence-harness.js';

const PARTIAL = '社員と工具をまとめて取り込むと、工具の側で失敗しても社員の分は反映されたまま残る';
const LOST_SAVE = '取り込みの予約を同時に2件保存すると、片方が消える（または保存に失敗する）';
const LOST_GMAIL = 'Gmail設定を2か所から同時に保存・削除すると、片方の変更が消える（削除した設定が戻ることもある）';
const TOKEN_OVERWRITE = 'Gmailのトークン更新の通信中に保存した設定は、更新の完了で古い値に戻る';
const REORDER_RACE = '件名パターンの並べ替えと削除が重なると、並べ替えが想定外の失敗になる';
const IMPORT_RACE = '同じCSVを同時に2回取り込むと、片方がエラーになる';
const BROKEN_FILE = '設定を同時に保存すると設定ファイルが壊れ、予約や Gmail設定が丸ごと無いものとして読まれることがある';

type Gmail = {
  clientId?: string; clientSecret?: string; subjectPattern?: string; fromEmail?: string; redirectUri?: string;
  access: boolean; refresh: boolean;
};
type Schedule = { name: string; cron: string; enabled: boolean; source: string };
type Pattern = { type: string; pattern: string; priority: number; enabled: boolean };
type Config = { enabled: boolean; manual: boolean; strategy: string; header: string };
type Weekly = { enabled: boolean; weekday: number; time: string; recipients: Array<{ localPart: string; kind: string }> };
type Item = { name: string; tag: string | null };
type Model = {
  gmail: Gmail;
  schedules: Record<string, Schedule>;
  patterns: Pattern[];
  configs: Record<string, Config | null>;
  weekly: Weekly;
  employees: Record<string, string>;
  items: Record<string, Item>;
};

const SECRETS = ['opseq-secret-alpha-0001', 'opseq-secret-beta-0002', 'opseq-access-token-zzzz', 'opseq-refresh-token-yyyy'];
const CLIENT_SECRETS = SECRETS.slice(0, 2);
const REDIRECT = 'http://opseq.invalid/api/gmail/oauth/callback';
const SCHEDULE_IDS = ['opseq-imp-sch0', 'opseq-imp-sch1', 'opseq-imp-sch2'];
const PATTERN_TYPE = 'riggingGears';
const PATTERNS = ['opseq 件名A', 'opseq 件名B', 'opseq 件名C'];
const CONFIG_TYPES = ['machines', 'riggingGears'];
const EMPLOYEES = ['99971', '99972', '99973'];
const ITEMS = ['TO9971', 'TO9972', 'TO9973'];
const HOLDER = 'TO9970';
const HOLDER_TAG = 'OPSEQ-IMP-HOLDER';
const NAMES = ['佐藤', '鈴木', '高橋', '田中'];

/** 模型の Gmail 設定を、画面に返る形（秘密は末尾4文字）にする。 */
const shown = (g: Gmail): Gmail => ({
  clientId: g.clientId, clientSecret: g.clientSecret ? `***${g.clientSecret.slice(-4)}` : undefined,
  subjectPattern: g.subjectPattern, fromEmail: g.fromEmail, redirectUri: g.redirectUri, access: g.access, refresh: g.refresh,
});
const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);
const applyGmail = (g: Gmail, body: Record<string, string>): Gmail => {
  const next = { ...g, ...body };
  if (body.fromEmail === '') next.fromEmail = undefined;
  return next;
};

async function openWorld() {
  const dir = await mkdtemp(path.join(tmpdir(), 'opseq-import-'));
  const original = { config: process.env.BACKUP_CONFIG_PATH, domain: process.env.ASSEMBLY_PROCEDURE_MAIL_DOMAIN };
  process.env.BACKUP_CONFIG_PATH = path.join(dir, 'backup.json');
  process.env.ASSEMBLY_PROCEDURE_MAIL_DOMAIN = 'opseq.invalid';
  const { prisma: db } = await import('../../lib/prisma.js');
  const { registerErrorHandler } = await import('../../plugins/error-handler.js');
  const { BackupConfigLoader } = await import('../../services/backup/backup-config.loader.js');
  const { GmailOAuthService } = await import('../../services/backup/gmail-oauth.service.js');
  const { initializeCsvImporters } = await import('../../services/imports/index.js');
  const { registerImportRoutes } = await import('../imports.js');
  const { registerCsvImportSubjectPatternRoutes } = await import('../csv-import-subject-patterns.js');
  const { registerCsvImportConfigRoutes } = await import('../csv-import-configs.js');
  const { registerGmailConfigRoutes } = await import('../gmail/config.js');
  const { registerGmailOAuthRoutes } = await import('../gmail/oauth.js');
  const { registerWeeklySummaryRoutes } = await import('../gmail/weekly-summary.js');
  const { createTestUser } = await import('./helpers.js');

  // Google へは接続しない。交換と更新だけを偽物にする。
  const tokens = { accessToken: SECRETS[2]!, refreshToken: SECRETS[3]!, expiresIn: 3600 };
  // 更新の通信中に届く操作は、偽物の通信の中で流す。
  const during: { run?: () => Promise<unknown> } = {};
  const spies = [
    vi.spyOn(GmailOAuthService.prototype, 'exchangeCodeForTokens').mockResolvedValue(tokens as never),
    vi.spyOn(GmailOAuthService.prototype, 'refreshAccessToken').mockImplementation(async () => {
      const run = during.run;
      delete during.run;
      await run?.();
      return tokens as never;
    }),
  ];

  initializeCsvImporters();
  const app = Fastify();
  registerErrorHandler(app);
  await app.register(multipart);
  await app.register(async (api) => {
    await registerImportRoutes(api);
    registerCsvImportSubjectPatternRoutes(api);
    registerCsvImportConfigRoutes(api);
    registerGmailConfigRoutes(api);
    registerGmailOAuthRoutes(api);
    registerWeeklySummaryRoutes(api);
  }, { prefix: '/api' });

  const admin = await createTestUser('ADMIN');
  const configIds = [...CONFIG_TYPES, 'employees', 'items'].map((type) => `master-config-${type}`);
  const saved = {
    configs: await db.csvDashboard.findMany({ where: { id: { in: configIds } } }),
    patterns: await db.csvImportSubjectPattern.findMany({ where: { importType: PATTERN_TYPE } }),
    weekly: await db.weeklySummarySendSettings.findMany(),
  };

  const send = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object | Buffer, headers: Record<string, string> = {}): Promise<Out> => {
    const out = await app.inject({
      method, url: `/api${url}`,
      headers: { authorization: `Bearer ${admin.token}`, host: 'opseq.invalid', ...headers },
      ...(payload ? { payload } : {}),
    });
    for (const secret of SECRETS) {
      expect(out.body.includes(secret), `決まりK[秘密の値が応答に出た]: ${method} ${url.split('?')[0]}`).toBe(false);
    }
    return { status: out.statusCode, body: out.body ? out.json() : {}, headers: out.headers };
  };
  const upload = (url: string, files: Record<string, string>) => {
    const boundary = `opseq${randomUUID()}`;
    const payload = Buffer.from(
      Object.entries(files).map(([field, text]) =>
        `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${field}.csv"\r\nContent-Type: text/csv\r\n\r\n${text}\r\n`).join('') +
      `--${boundary}--\r\n`);
    return send('POST', url, payload, { 'content-type': `multipart/form-data; boundary=${boundary}` });
  };

  const clearData = async () => {
    await db.item.deleteMany({ where: { itemCode: { in: [...ITEMS, HOLDER] } } });
    await db.employee.deleteMany({ where: { employeeCode: { in: EMPLOYEES } } });
    await db.csvDashboard.deleteMany({ where: { id: { in: configIds } } });
    await db.csvImportSubjectPattern.deleteMany({ where: { importType: PATTERN_TYPE } });
    await db.weeklySummarySendSettings.deleteMany({});
    await rm(process.env.BACKUP_CONFIG_PATH!, { force: true });
  };
  const employeeRows = async () =>
    Object.fromEntries((await db.employee.findMany({ where: { employeeCode: { in: EMPLOYEES } } })).map((e) => [e.employeeCode, e.lastName]));

  const EMPTY_CONFIG = JSON.stringify({ version: '1.0', storage: { provider: 'local', options: {} }, targets: [] });
  /** 同時に保存した直後に呼ぶ。壊れていたら数えて置き直し、設定ファイルにあった分を模型からも消す。 */
  const repairedBrokenFile = async (model: Model) => {
    try {
      JSON.parse(await readFile(process.env.BACKUP_CONFIG_PATH!, 'utf8'));
      return false;
    } catch {
      countKnown(BROKEN_FILE);
      await writeFile(process.env.BACKUP_CONFIG_PATH!, EMPTY_CONFIG);
      model.gmail = { access: false, refresh: false };
      model.schedules = {};
      return true;
    }
  };
  const world = {
    repairedBrokenFile,
    db, send, upload, employeeRows, during,
    gmail: async (): Promise<Gmail> => {
      const g = (await send('GET', '/gmail/config')).body;
      return {
        clientId: g.clientId, clientSecret: g.clientSecret, subjectPattern: g.subjectPattern,
        fromEmail: g.fromEmail, redirectUri: g.redirectUri, access: g.hasAccessToken, refresh: g.hasRefreshToken,
      };
    },
    patternId: async (pattern: string) =>
      (await db.csvImportSubjectPattern.findFirst({ where: { importType: PATTERN_TYPE, pattern } }))?.id ?? randomUUID(),
    patternIds: async () =>
      (await db.csvImportSubjectPattern.findMany({ where: { importType: PATTERN_TYPE }, orderBy: { pattern: 'desc' } })).map((p) => p.id),
    reset: async (): Promise<Model> => {
      await clearData();
      await db.item.create({ data: { itemCode: HOLDER, name: '持ち主', nfcTagUid: HOLDER_TAG } });
      // 本番と同じく設定ファイルがある状態から始める。
      await writeFile(process.env.BACKUP_CONFIG_PATH!, EMPTY_CONFIG);
      BackupConfigLoader.setConfigPath(process.env.BACKUP_CONFIG_PATH!);
      const weekly = (await send('GET', '/admin/weekly-summary/settings')).body.settings as Weekly;
      return { gmail: { access: false, refresh: false }, schedules: {}, patterns: [], configs: {}, weekly, employees: {}, items: {} };
    },
    read: async () => {
      const gmail = await world.gmail();
      const schedules = (await send('GET', '/imports/schedule')).body.schedules as any[];
      const patterns = (await send('GET', `/csv-import-subject-patterns?importType=${PATTERN_TYPE}`)).body.patterns as any[];
      const configs: Record<string, Config | null> = {};
      for (const type of CONFIG_TYPES) {
        const c = (await send('GET', `/csv-import-configs/${type}`)).body.config;
        if (c) configs[type] = { enabled: c.enabled, manual: c.allowedManualImport, strategy: c.importStrategy, header: c.columnDefinitions[0].csvHeaderCandidates[0] };
      }
      const items = await db.item.findMany({ where: { itemCode: { in: [...ITEMS, HOLDER] } } });
      return {
        gmail,
        schedules: Object.fromEntries(schedules.filter((s) => SCHEDULE_IDS.includes(s.id))
          .map((s) => [s.id, { name: s.name, cron: s.schedule, enabled: s.enabled, source: s.targets[0].source }])),
        patterns: patterns.map((p) => ({ type: p.importType, pattern: p.pattern, priority: p.priority, enabled: p.enabled }))
          .sort((a, b) => a.pattern.localeCompare(b.pattern)),
        configs,
        weekly: (await send('GET', '/admin/weekly-summary/settings')).body.settings,
        employees: await employeeRows(),
        items: Object.fromEntries(items.map((i) => [i.itemCode, { name: i.name, tag: i.nfcTagUid }])),
      };
    },
    expected: (model: Model) => ({
      ...model,
      gmail: shown(model.gmail),
      patterns: [...model.patterns].sort((a, b) => a.pattern.localeCompare(b.pattern)),
      items: { ...model.items, [HOLDER]: { name: '持ち主', tag: HOLDER_TAG } },
    }),
    close: async () => {
      await clearData();
      for (const row of saved.configs) await db.csvDashboard.create({ data: row as never });
      for (const row of saved.patterns) await db.csvImportSubjectPattern.create({ data: row });
      for (const row of saved.weekly) await db.weeklySummarySendSettings.create({ data: row as never });
      await db.authSession.deleteMany({ where: { userId: admin.user.id } }).catch(() => undefined);
      await db.user.delete({ where: { id: admin.user.id } }).catch(() => undefined);
      await app.close();
      await db.$disconnect();
      spies.forEach((spy) => spy.mockRestore());
      await rm(dir, { recursive: true, force: true });
      if (original.config === undefined) delete process.env.BACKUP_CONFIG_PATH;
      else process.env.BACKUP_CONFIG_PATH = original.config;
      if (original.domain === undefined) delete process.env.ASSEMBLY_PROCEDURE_MAIL_DOMAIN;
      else process.env.ASSEMBLY_PROCEDURE_MAIL_DOMAIN = original.domain;
    },
  };
  return world;
}

type ImportWorld = Awaited<ReturnType<typeof openWorld>> & World<Model>;

const op = (told: string, send: Op<Model>['send'], apply: Op<Model>['apply'], extra: Partial<Op<Model>> = {}): Op<Model> => ({ told, send, apply, ...extra });

const scheduleBody = (id: string, v: number[]) => ({
  id,
  name: `予約${v[0]! % 4}`,
  provider: 'dropbox',
  targets: [{ type: 'employees', source: `/opseq/employees${v[1]! % 3}.csv` }],
  schedule: `0 ${v[2]! % 6} * * *`,
  enabled: v[3]! % 2 === 0,
});
const scheduleOf = (b: ReturnType<typeof scheduleBody>): Schedule => ({ name: b.name, cron: b.schedule, enabled: b.enabled, source: b.targets[0]!.source });

/** 社員CSV。bad は名前が空の行を混ぜる。 */
const employeeCsv = (rows: Array<[string, string]>, bad: boolean) =>
  ['employeeCode,lastName,firstName', ...rows.map(([code, name]) => `${code},${name},太郎`), ...(bad ? ['99973,,太郎'] : [])].join('\n');
const itemCsv = (rows: Array<[string, Item]>, bad: boolean) =>
  ['itemCode,name,nfcTagUid', ...rows.map(([code, i]) => `${code},${i.name},${i.tag ?? ''}`), ...(bad ? ['X1,誤り,'] : [])].join('\n');
const pickRows = <T>(codes: string[], mask: number, make: (code: string, index: number) => T): Array<[string, T]> =>
  codes.flatMap((code, i) => ((mask % 7) + 1) & (1 << i) ? [[code, make(code, i)] as [string, T]] : []);
const employeeRowsOf = (v: number[]) => pickRows(EMPLOYEES, v[0]!, (_code, i) => NAMES[(v[1]! + i) % NAMES.length]!);
const itemRowsOf = (v: number[]) =>
  pickRows<Item>(ITEMS, v[2]!, (_code, i) => ({ name: `工具${(v[3]! + i) % 4}`, tag: v[4]! % 2 === 0 ? `OPSEQ-IMP-T${i}` : null }));

const checkSummary = (told: string, summary: any, before: object, rows: Array<[string, unknown]>) => {
  const created = rows.filter(([code]) => !(code in before)).length;
  expect({ processed: summary?.processed, created: summary?.created }, `決まりI[取り込みの件数が違う]: ${told}`)
    .toEqual({ processed: rows.length, created });
};

const kinds: Record<string, Kind<Model, ImportWorld>> = {
  gmail: {
    weight: 4,
    op: (world, _model, _terminal, v) => {
      const body: Record<string, string> = {};
      if (v[0]! % 2 === 0) body.clientId = `client-${v[1]! % 3}`;
      if (v[2]! % 2 === 0) body.clientSecret = pick(CLIENT_SECRETS, v[3]);
      if (v[4]! % 3 === 0) body.subjectPattern = `件名${v[5]! % 3}`;
      if (v[6]! % 3 === 0) body.fromEmail = v[7]! % 3 === 0 ? '' : `from${v[7]! % 2}@opseq.invalid`;
      return op(`Gmail設定を保存 ${Object.keys(body).join('/')}`, () => world.send('PUT', '/gmail/config', body), (m) => {
        Object.assign(m.gmail, body);
        if (body.fromEmail === '') m.gmail.fromEmail = undefined;
        return 200;
      }, { solo: true });
    },
  },
  gmailDelete: {
    weight: 1,
    op: (world) => op('Gmail設定を削除', () => world.send('DELETE', '/gmail/config'), (m) => {
      m.gmail = { access: false, refresh: false };
      return 200;
    }, { solo: true }),
  },
  gmailTwice: {
    weight: 1,
    op: (world, _model, _terminal, v) => {
      const first = { clientId: `client-twin${v[0]! % 3}` };
      const second = { fromEmail: `twin${v[1]! % 3}@opseq.invalid` };
      const remove = v[2]! % 2 === 0;
      const told = remove ? 'Gmail設定の削除と保存を同時に送る' : 'Gmail設定の保存を同時に2件送る';
      return op(told, async () => {
        const outs = await Promise.all([
          remove ? world.send('DELETE', '/gmail/config') : world.send('PUT', '/gmail/config', first),
          world.send('PUT', '/gmail/config', second),
        ]);
        return { status: 200, body: { statuses: outs.map((o) => o.status) }, headers: {} };
      }, () => 200, {
        solo: true,
        once: true,
        adopt: async (out, m) => {
          if (await world.repairedBrokenFile(m)) return;
          const empty: Gmail = { access: false, refresh: false };
          // どちらかの順に1件ずつ処理した結果なら正しい。
          const allowed = remove
            ? [empty, applyGmail(empty, second)]
            : [applyGmail(applyGmail(m.gmail, first), second)];
          const actual = await world.gmail();
          const match = allowed.find((g) => same(shown(g), actual));
          if (match && same(out.body.statuses, [200, 200])) {
            m.gmail = match;
            return;
          }
          // 既知の不具合の形: 片方以上が成功し、残りは 500 で、結果は片方だけを反映したもの。
          const oneSided = remove
            ? [empty, applyGmail(empty, second), applyGmail(m.gmail, second)]
            : [applyGmail(m.gmail, first), applyGmail(m.gmail, second)];
          const statuses = out.body.statuses as number[];
          const left = [...allowed, ...oneSided].find((g) => same(shown(g), actual));
          expect(statuses.includes(200) && statuses.every((s) => s === 200 || s === 500) && !!left,
            `決まりT[同時の保存の結果が違う]: ${told} ${statuses} ${JSON.stringify(actual)}`).toBe(true);
          countKnown(LOST_GMAIL);
          m.gmail = left!;
        },
      });
    },
  },
  refreshWhileSaving: {
    weight: 1,
    op: (world, model, _terminal, v) => {
      if (!model.gmail.refresh || !model.gmail.clientId || !model.gmail.clientSecret) return null;
      const body = { fromEmail: `during${v[0]! % 4}@opseq.invalid` };
      const told = 'Gmailのトークンを更新している間に設定を保存';
      return op(told, async () => {
        let saved: Out | undefined;
        world.during.run = async () => { saved = await world.send('PUT', '/gmail/config', body); };
        const refreshed = await world.send('POST', '/gmail/oauth/refresh');
        return { status: refreshed.status, body: { saved: saved?.status }, headers: {} };
      }, () => 200, {
        solo: true,
        once: true,
        adopt: async (out, m) => {
          expect([out.status, out.body.saved], `決まりH[応答が想定と違う]: ${told}`).toEqual([200, 200]);
          const refreshed = { ...m.gmail, access: true, redirectUri: m.gmail.redirectUri ?? REDIRECT };
          const correct = applyGmail(refreshed, body);
          if (same(shown(correct), await world.gmail())) m.gmail = correct;
          else {
            countKnown(TOKEN_OVERWRITE);
            m.gmail = refreshed;
          }
        },
      });
    },
  },
  authorize: {
    weight: 2,
    op: (world, model) => {
      const ready = !!(model.gmail.clientId && model.gmail.clientSecret);
      return op('Gmailの認可（偽物の Google）', async () => {
        const first = await world.send('GET', '/gmail/oauth/authorize');
        if (first.status !== 200) return first;
        return world.send('GET', `/gmail/oauth/callback?code=opseq&state=${first.body.state}`);
      }, (m) => {
        if (!ready) return 400;
        Object.assign(m.gmail, { access: true, refresh: true, redirectUri: m.gmail.redirectUri ?? REDIRECT });
        return 200;
      }, { solo: true });
    },
  },
  refreshToken: {
    weight: 1,
    op: (world) => op('Gmailのトークンを更新', () => world.send('POST', '/gmail/oauth/refresh'), (m) => {
      if (!m.gmail.refresh || !m.gmail.clientId || !m.gmail.clientSecret) return 400;
      Object.assign(m.gmail, { access: true, redirectUri: m.gmail.redirectUri ?? REDIRECT });
      return 200;
    }, { solo: true }),
  },
  scheduleCreate: {
    weight: 3,
    op: (world, _model, _terminal, v) => {
      const body = scheduleBody(pick(SCHEDULE_IDS, v[4]), v);
      return op(`予約 ${body.id} を追加`, () => world.send('POST', '/imports/schedule', body), (m) => {
        if (m.schedules[body.id]) return 409;
        m.schedules[body.id] = scheduleOf(body);
        return 200;
      }, { solo: true });
    },
  },
  scheduleUpdate: {
    weight: 3,
    op: (world, _model, _terminal, v) => {
      const { id, provider: _provider, ...body } = scheduleBody(pick(SCHEDULE_IDS, v[4]), v);
      return op(`予約 ${id} を変更`, () => world.send('PUT', `/imports/schedule/${id}`, body), (m) => {
        if (!m.schedules[id]) return 404;
        m.schedules[id] = scheduleOf({ ...body, id, provider: 'dropbox' });
        return 200;
      }, { solo: true });
    },
  },
  scheduleDelete: {
    weight: 2,
    op: (world, _model, _terminal, v) => {
      const id = v[0]! % 5 === 0 ? FKOJUNST_CSV_IMPORT_SCHEDULE_ID : pick(SCHEDULE_IDS, v[1]);
      return op(`予約 ${id} を削除`, () => world.send('DELETE', `/imports/schedule/${id}`), (m) => {
        if (id === FKOJUNST_CSV_IMPORT_SCHEDULE_ID) return 400;
        if (!m.schedules[id]) return 404;
        delete m.schedules[id];
        return 200;
      }, { solo: true });
    },
  },
  scheduleTwice: {
    weight: 1,
    op: (world, model, _terminal, v) => {
      const free = SCHEDULE_IDS.filter((id) => !model.schedules[id]);
      if (free.length < 2) return null;
      const bodies = free.slice(0, 2).map((id, i) => scheduleBody(id, [v[0]! + i, v[1]! + i, v[2]! + i, v[3]!]));
      const told = '予約を同時に2件追加';
      return op(told, async () => {
        const outs = await Promise.all(bodies.map((body) => world.send('POST', '/imports/schedule', body)));
        return { status: 200, body: { statuses: outs.map((o) => o.status) }, headers: {} };
      }, () => 200, {
        solo: true,
        once: true,
        adopt: async (out, m) => {
          if (await world.repairedBrokenFile(m)) return;
          const stored = ((await world.send('GET', '/imports/schedule')).body.schedules as any[]).map((s) => s.id);
          const kept = bodies.filter((b) => stored.includes(b.id));
          kept.forEach((b) => { m.schedules[b.id] = scheduleOf(b); });
          const statuses = out.body.statuses as number[];
          if (kept.length === bodies.length) {
            expect(statuses, `決まりT[同時の保存の応答が違う]: ${told}`).toEqual([200, 200]);
            return;
          }
          // 既知の不具合の形: ちょうど1件が残り、応答は 200 か 500。
          expect(kept.length === 1 && statuses.includes(200) && statuses.every((s) => s === 200 || s === 500),
            `決まりT[同時の保存の結果が違う]: ${told} ${statuses} 残り${kept.length}件`).toBe(true);
          countKnown(LOST_SAVE);
        },
      });
    },
  },
  patternCreate: {
    weight: 3,
    op: (world, _model, _terminal, v) => {
      const pattern = v[0]! % 6 === 0 ? ASSEMBLY_PROCEDURE_GMAIL_SUBJECT : pick(PATTERNS, v[1]);
      const priority = v[2]! % 3;
      return op(`件名パターン ${pattern} を追加`, () => world.send('POST', '/csv-import-subject-patterns', { importType: PATTERN_TYPE, pattern, priority }), (m) => {
        if (pattern === ASSEMBLY_PROCEDURE_GMAIL_SUBJECT) return 400;
        if (m.patterns.some((p) => p.pattern === pattern)) return 409;
        m.patterns.push({ type: PATTERN_TYPE, pattern, priority, enabled: true });
        return 201;
      });
    },
  },
  patternUpdate: {
    weight: 2,
    op: (world, _model, _terminal, v) => {
      const pattern = pick(PATTERNS, v[0]);
      const body = { priority: v[1]! % 4, enabled: v[2]! % 2 === 0 };
      return op(`件名パターン ${pattern} を変更`, async () => world.send('PUT', `/csv-import-subject-patterns/${await world.patternId(pattern)}`, body), (m) => {
        const found = m.patterns.find((p) => p.pattern === pattern);
        if (!found) return 404;
        Object.assign(found, body);
        return 200;
      }, { solo: true });
    },
  },
  patternDelete: {
    weight: 2,
    op: (world, _model, _terminal, v) => {
      const pattern = pick(PATTERNS, v[0]);
      return op(`件名パターン ${pattern} を削除`, async () => world.send('DELETE', `/csv-import-subject-patterns/${await world.patternId(pattern)}`), (m) => {
        const index = m.patterns.findIndex((p) => p.pattern === pattern);
        if (index < 0) return 404;
        m.patterns.splice(index, 1);
        return 200;
      }, { solo: true });
    },
  },
  patternReorder: {
    weight: 1,
    op: (world, model) => {
      if (!model.patterns.length) return null;
      return op('件名パターンを並べ替え', async () => world.send('POST', '/csv-import-subject-patterns/reorder', { importType: PATTERN_TYPE, orderedIds: await world.patternIds() }), (m) => {
        [...m.patterns].sort((a, b) => (a.pattern < b.pattern ? 1 : -1)).forEach((p, index) => { p.priority = index; });
        return 200;
      }, { solo: true });
    },
  },
  reorderWhileDeleting: {
    weight: 1,
    op: (world, model, _terminal, v) => {
      if (model.patterns.length < 2) return null;
      const gone = pick(model.patterns, v[0]).pattern;
      const told = `件名パターンの並べ替えと ${gone} の削除を同時に送る`;
      return op(told, async () => {
        const orderedIds = await world.patternIds();
        const id = await world.patternId(gone);
        const [reordered, deleted] = await Promise.all([
          world.send('POST', '/csv-import-subject-patterns/reorder', { importType: PATTERN_TYPE, orderedIds }),
          world.send('DELETE', `/csv-import-subject-patterns/${id}`),
        ]);
        return { status: 200, body: { reordered: reordered.status, deleted: deleted.status }, headers: {} };
      }, () => 200, {
        solo: true,
        once: true,
        adopt: async (out, m) => {
          expect(out.body.deleted, `決まりH[応答が想定と違う]: ${told}`).toBe(200);
          const next = [...m.patterns].sort((a, b) => (a.pattern < b.pattern ? 1 : -1)).map((p, priority) => ({ ...p, priority }));
          // 200 は並べ替えが先、400 は削除が先。404（途中で対象が消えた）は既知の不具合。
          if (out.body.reordered === 200) m.patterns = next;
          else if (out.body.reordered === 404) countKnown(REORDER_RACE);
          else expect(out.body.reordered, `決まりH[応答が想定と違う]: ${told}`).toBe(400);
          m.patterns = m.patterns.filter((p) => p.pattern !== gone);
        },
      });
    },
  },
  columns: {
    weight: 2,
    op: (world, _model, _terminal, v) => {
      const type = pick(CONFIG_TYPES, v[0]);
      const config: Config = { enabled: v[1]! % 2 === 0, manual: v[2]! % 2 === 0, strategy: v[3]! % 2 === 0 ? 'UPSERT' : 'REPLACE', header: `見出し${v[4]! % 3}` };
      const empty = v[5]! % 6 === 0;
      const body = {
        enabled: config.enabled, allowedManualImport: config.manual, importStrategy: config.strategy,
        columnDefinitions: empty ? [] : [{ internalName: 'code', displayName: '番号', csvHeaderCandidates: [config.header], dataType: 'string', order: 0 }],
      };
      return op(`${type} の列の設定を保存${empty ? '（列が空）' : ''}`, () => world.send('PUT', `/csv-import-configs/${type}`, body), (m) => {
        if (empty) return 400;
        m.configs[type] = config;
        return 200;
      }, { solo: true });
    },
  },
  weekly: {
    weight: 3,
    op: (world, _model, _terminal, v) => {
      const recipients = ['aoki', 'baba', 'chiba'].flatMap((localPart, i) => (v[3]! >> i) % 2 ? [{ localPart, kind: v[4]! % 2 === i % 2 ? 'to' : 'cc' }] : []);
      if (v[5]! % 5 === 0 && recipients[0]) recipients.push(recipients[0]);
      const body: Weekly = { enabled: v[0]! % 2 === 0, weekday: v[1]! % 7, time: pick(['5:00', '7:30', '12:30'], v[2]), recipients };
      const refused = new Set(recipients.map((r) => r.localPart)).size !== recipients.length || (body.enabled && !recipients.some((r) => r.kind === 'to'));
      return op(`週次まとめの設定を保存${refused ? '（不正）' : ''}`, () => world.send('PUT', '/admin/weekly-summary/settings', body), (m) => {
        if (refused) return 400;
        m.weekly = body;
        return 200;
      }, { solo: true });
    },
  },
  importEmployees: {
    weight: 4,
    op: (world, _model, _terminal, v) => {
      const rows = employeeRowsOf(v);
      const bad = v[5]! % 5 === 0;
      const told = `社員CSVを取り込む ${rows.map(([c]) => c).join('/')}${bad ? '（誤り行あり）' : ''}`;
      return op(told, () => world.upload('/imports/master/employees', { file: employeeCsv(rows, bad) }), () => 200, {
        solo: true,
        adopt: async (out, m) => {
          expect(out.status, `決まりH[応答が想定と違う]: ${told} ${JSON.stringify(out.body)}`).toBe(bad ? 400 : 200);
          if (bad) return;
          checkSummary(told, out.body.summary.employees, m.employees, rows);
          rows.forEach(([code, name]) => { m.employees[code] = name; });
        },
      });
    },
  },
  importItems: {
    weight: 4,
    op: (world, _model, _terminal, v) => {
      const rows = itemRowsOf(v);
      const bad = v[5]! % 6 === 0;
      const taken = !bad && v[5]! % 6 === 1;
      if (taken) rows[rows.length - 1]![1] = { ...rows[rows.length - 1]![1], tag: HOLDER_TAG };
      const told = `工具CSVを取り込む ${rows.map(([c]) => c).join('/')}${bad ? '（誤り行あり）' : taken ? '（他の工具のタグ）' : ''}`;
      return op(told, () => world.upload('/imports/master/items', { file: itemCsv(rows, bad) }), () => 200, {
        solo: true,
        adopt: async (out, m) => {
          expect(out.status, `決まりH[応答が想定と違う]: ${told} ${JSON.stringify(out.body)}`).toBe(bad || taken ? 400 : 200);
          if (bad || taken) return;
          checkSummary(told, out.body.summary.items, m.items, rows);
          rows.forEach(([code, item]) => { m.items[code] = { ...item }; });
        },
      });
    },
  },
  importTwice: {
    weight: 2,
    op: (world, _model, _terminal, v) => {
      const rows = itemRowsOf(v);
      const told = `同じ工具CSVを同時に2回取り込む ${rows.map(([c]) => c).join('/')}`;
      return op(told, async () => {
        const csv = itemCsv(rows, false);
        const outs = await Promise.all([0, 1].map(() => world.upload('/imports/master/items', { file: csv })));
        const failed = outs.filter((o) => o.status !== 200).map((o) => ({ status: o.status, body: o.body }));
        return { status: 200, body: { succeeded: outs.length - failed.length, failed }, headers: {} };
      }, () => 200, {
        solo: true,
        once: true,
        adopt: async (out, m) => {
          // 二重にならないことは読み直しが確かめる。少なくとも片方は成功し、失敗は先に入った行との重なりだけが既知。
          const failed = out.body.failed as Array<{ status: number; body: any }>;
          expect(out.body.succeeded, `決まりH[応答が想定と違う]: ${told} ${JSON.stringify(failed)}`).toBeGreaterThanOrEqual(1);
          if (failed.length) {
            // 重なりの形は、一意制約の失敗か、同じ番号の行が持つタグを他の工具の物と見た失敗。
            const overlap = /P2002|itemCode="([^"]+)"で使用されています。itemCode="\1"では/;
            expect(failed.every((f) => f.status === 400 && (overlap.test(String(f.body?.message)) || f.body?.errorCode === 'P2002')),
              `決まりH[応答が想定と違う]: ${told} ${JSON.stringify(failed)}`).toBe(true);
            countKnown(IMPORT_RACE);
          }
          rows.forEach(([code, item]) => { m.items[code] = { ...item }; });
        },
      });
    },
  },
  importBoth: {
    weight: 3,
    op: (world, _model, _terminal, v) => {
      const employees = employeeRowsOf(v);
      const items = itemRowsOf(v);
      const bad = v[5]! % 6 === 0;
      const taken = !bad && v[5]! % 6 === 1;
      if (taken) items[items.length - 1]![1] = { ...items[items.length - 1]![1], tag: HOLDER_TAG };
      const told = `社員と工具をまとめて取り込む${bad ? '（工具に誤り行）' : taken ? '（工具に他の工具のタグ）' : ''}`;
      return op(told, () => world.upload('/imports/master', { employees: employeeCsv(employees, false), items: itemCsv(items, bad) }), () => 200, {
        solo: true,
        adopt: async (out, m) => {
          expect(out.status, `決まりH[応答が想定と違う]: ${told} ${JSON.stringify(out.body)}`).toBe(bad || taken ? 400 : 200);
          if (taken) {
            // 読めない行は全体を止めるが、保存の段階の失敗は種類ごと。社員の分が残っていれば既知の不具合として写す。
            const applied = { ...m.employees, ...Object.fromEntries(employees) };
            const stored = await world.employeeRows();
            if (JSON.stringify(Object.entries(stored).sort()) !== JSON.stringify(Object.entries(m.employees).sort())) {
              m.employees = applied;
              countKnown(PARTIAL);
            }
            return;
          }
          if (bad) return;
          checkSummary(told, out.body.summary.employees, m.employees, employees);
          checkSummary(told, out.body.summary.items, m.items, items);
          employees.forEach(([code, name]) => { m.employees[code] = name; });
          items.forEach(([code, item]) => { m.items[code] = { ...item }; });
        },
      });
    },
  },
};

defineOperationSequences<Model, ImportWorld>({
  title: 'CSV取り込み・Gmail設定の操作の組み合わせ',
  env: {
    seed: process.env.IMPORT_SETTINGS_SEQUENCE_SEED, runs: process.env.IMPORT_SETTINGS_SEQUENCE_RUNS,
    maxCommands: process.env.IMPORT_SETTINGS_SEQUENCE_MAX_COMMANDS, timeLimit: process.env.IMPORT_SETTINGS_SEQUENCE_TIME_LIMIT_MS,
    replay: process.env.IMPORT_SETTINGS_SEQUENCE_REPLAY,
  },
  open: openWorld as unknown as () => Promise<ImportWorld>,
  kinds,
  fixed: [
    {
      name: 'Gmail設定の保存・認可・更新・削除と、週次まとめ・列の設定',
      steps: [
        ['authorize', [0]], ['gmail', [0, 0, 1, 0, 0, 0, 0, 0, 1]], ['authorize', [0]], ['refreshToken', [0]],
        ['gmail', [0, 1, 1, 1, 2, 1, 1, 1, 1]], ['gmail', [0, 1, 1, 1, 1, 1, 1, 0, 3]], ['resend', [0]], ['gmailDelete', [0]], ['refreshToken', [0]],
        ['weekly', [0, 0, 2, 1, 1, 0, 1]], ['weekly', [0, 0, 2, 1, 0, 0, 1]], ['weekly', [0, 1, 3, 2, 3, 1, 1]],
        ['columns', [0, 0, 0, 1, 1, 1, 1]], ['columns', [0, 1, 0, 0, 0, 2, 1]], ['columns', [0, 1, 0, 0, 0, 0, 0]],
      ],
    },
    {
      name: '予約と件名パターンの追加・変更・削除',
      steps: [
        ['scheduleCreate', [0, 1, 1, 1, 0, 0]], ['resend', [0]], ['scheduleUpdate', [0, 2, 2, 2, 1, 0]], ['scheduleUpdate', [0, 2, 2, 2, 1, 1]],
        ['scheduleDelete', [0, 0, 0]], ['scheduleDelete', [0, 1, 0]], ['scheduleDelete', [0, 1, 0]],
        ['patternCreate', [0, 1, 0, 0]], ['patternCreate', [0, 1, 1, 2]], ['resend', [0]], ['patternCreate', [0, 0, 0, 0]], ['patternReorder', [0]],
        ['patternUpdate', [0, 0, 3, 1]], ['patternDelete', [0, 1]], ['patternDelete', [0, 1]], ['together', [0, 10, 1, 1, 10, 2, 2, 0, 0]],
      ],
    },
    {
      name: '同じCSVの再取り込みと、失敗する取り込み',
      steps: [
        ['importEmployees', [0, 2, 0, 0, 0, 0, 1]], ['resend', [0]], ['importEmployees', [0, 6, 1, 0, 0, 0, 5]],
        ['importItems', [0, 0, 0, 2, 1, 0, 2]], ['resend', [0]], ['importItems', [0, 0, 0, 2, 1, 0, 6]], ['importItems', [0, 0, 0, 2, 2, 0, 7]],
        ['importBoth', [0, 6, 1, 6, 2, 0, 2]], ['importBoth', [0, 6, 2, 6, 3, 0, 6]],
      ],
    },
    {
      name: '社員と工具をまとめた取り込みで、工具の側が失敗する',
      steps: [['importBoth', [0, 2, 0, 2, 0, 0, 7]]],
      known: [PARTIAL],
    },
    {
      name: '予約を同時に2件追加する',
      steps: [['scheduleTwice', [0, 1, 2, 3, 0]]],
      maybe: [LOST_SAVE, BROKEN_FILE],
    },
    {
      name: 'Gmailのトークン更新の通信中に設定を保存する',
      steps: [['gmail', [0, 0, 1, 0, 0, 1, 0, 1, 1]], ['authorize', [0]], ['refreshWhileSaving', [0, 1]]],
      known: [TOKEN_OVERWRITE],
    },
    {
      name: 'Gmail設定の同時保存・削除、並べ替えと削除の同時実行、同じCSVの同時取り込み',
      steps: [
        ['gmailTwice', [0, 1, 1, 1]], ['gmailTwice', [0, 2, 2, 0]],
        ['patternCreate', [0, 1, 0, 0]], ['patternCreate', [0, 1, 1, 1]], ['patternCreate', [0, 1, 2, 2]], ['reorderWhileDeleting', [0, 0]],
        ['importTwice', [0, 0, 0, 6, 1, 0]], ['importTwice', [0, 0, 0, 6, 2, 0]],
      ],
      maybe: [LOST_GMAIL, BROKEN_FILE, REORDER_RACE, IMPORT_RACE],
    },
  ],
});
