/**
 * バックアップ（対象の設定・実行・復元）の操作の組み合わせ点検。
 * 対象の追加・変更・削除、手動と内部からの実行、復元、控えの破損、元データの変更を混ぜ、
 * 毎回の手順のあとに設定の対象・控えのファイル・履歴・復元先・社員と工具が独立した模型と一致することを確かめる。
 *
 * 保存先と元ファイルは一時フォルダ、DB はテスト用だけ。予定の読み直しは偽物に差し替える。
 * 流さない操作: データベースの控えと復元、Dropbox・Gmail の保存先と接続、予定時刻での実行、復元前の自動の控え。
 * 結果の行（OPSEQ_RESULT）は operation-sequence-harness.ts が出す。
 */
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import Fastify from 'fastify';
import { expect, vi } from 'vitest';

import { countKnown, defineOperationSequences, pick, type Kind, type Op, type Out, type World } from './operation-sequence-harness.js';

const SAME_NAME = '同じ名前のファイルを2つ対象にすると、片方の世代整理でもう片方の控えが消される';
const STALE_INDEX = 'ほかの端末が対象を消した後、古い一覧のまま削除すると、違う対象が消える';
const LOST_ADD = '対象の追加を2件同時に保存すると、片方が消える（または保存に失敗する）';
const BROKEN_FILE = '設定を同時に保存すると設定ファイルが壊れ、対象が丸ごと無いものとして読まれることがある';
const MISSING_500 = '消えた控えを復元しようとすると、理由の分からないサーバーエラーになる';

/** a と b はファイル名が同じ。d は存在しない。 */
const FILES = ['a/memo.txt', 'b/memo.txt', 'c/note.txt', 'd/none.txt'];
const MISSING_FILE = 3;
const SPECS = [0, 1, 2, 3, 4, 5]; // 0-3 はファイル、4 は社員の CSV、5 は工具の CSV
const EMPLOYEES = ['99961', '99962'];
const ITEMS = ['TO9961', 'TO9962'];
const SECRET = 'opseq-backup-client-secret-9f3a';
const SCHEDULE = '0 3 1 1 *';

type Target = { spec: number; enabled: boolean; keep: number | null; schedule: string | null };
type Rows = Record<string, string>;
type Backup = { path: string; spec: number; content: string; rows?: Rows; broken: boolean };
type Model = {
  targets: Target[];
  seen: Array<Target[] | undefined>;
  sources: string[];
  backups: Backup[];
  gone: string[];
  history: string[];
  restored: Record<string, string>;
  employees: Rows;
  items: Rows;
  counter: number;
};

const basename = (spec: number) => (spec < 4 ? path.basename(FILES[spec]!) : spec === 4 ? 'employees' : 'items');
const kindOf = (spec: number) => (spec < 4 ? 'file' : 'csv');

async function openWorld() {
  const dir = await mkdtemp(path.join(tmpdir(), 'opseq-backup-'));
  const storage = path.join(dir, 'storage');
  const configPath = path.join(dir, 'backup.json');
  const key = randomBytes(32);
  const originalEnv = {
    BACKUP_CONFIG_PATH: process.env.BACKUP_CONFIG_PATH,
    BACKUP_STORAGE_DIR: process.env.BACKUP_STORAGE_DIR,
    BACKUP_ENCRYPTION_KEY: process.env.BACKUP_ENCRYPTION_KEY,
  };
  process.env.BACKUP_CONFIG_PATH = configPath;
  process.env.BACKUP_STORAGE_DIR = storage;
  process.env.BACKUP_ENCRYPTION_KEY = key.toString('base64');

  const { prisma: db } = await import('../../lib/prisma.js');
  const { registerErrorHandler } = await import('../../plugins/error-handler.js');
  const { registerBackupRoutes } = await import('../backup.js');
  const { getBackupScheduler } = await import('../../services/backup/backup-scheduler.js');
  const { getKioskDocumentGmailScheduler } = await import('../../services/kiosk-documents/kiosk-document-gmail.scheduler.js');
  const { decryptBackupIfEncrypted, isEncryptedBackup } = await import('../../services/backup/storage/backup-encryption.js');
  const { initializeCsvImporters } = await import('../../services/imports/index.js');
  const { createTestUser } = await import('./helpers.js');
  initializeCsvImporters();
  const spies = [
    vi.spyOn(getBackupScheduler(), 'reload').mockResolvedValue(undefined),
    vi.spyOn(getKioskDocumentGmailScheduler(), 'reload').mockResolvedValue(undefined),
  ];

  const app = Fastify();
  registerErrorHandler(app);
  await app.register(async (api) => {
    await registerBackupRoutes(api);
  }, { prefix: '/api' });
  const admin = await createTestUser('ADMIN');

  const source = (spec: number) => (spec < 4 ? path.join(dir, 'src', FILES[spec]!) : spec === 4 ? 'employees' : 'items');
  const send = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object): Promise<Out> => {
    const out = await app.inject({
      method, url: `/api${url}`,
      headers: { authorization: `Bearer ${admin.token}` },
      ...(payload ? { payload } : {}),
    });
    expect(out.body.includes(SECRET), `決まりK[秘密の値が応答に出た]: ${method} ${url.split('?')[0]}`).toBe(false);
    const body = out.body ? out.json() : {};
    // 全ての保存先で失敗した時は、理由を付けた 500 を返すのが仕様。サーバーエラーとは分けて扱う。
    const refused = out.statusCode === 500 && String(body.message).startsWith('Backup failed on all providers');
    return { status: refused ? 422 : out.statusCode, body, headers: out.headers };
  };

  const walk = async (root: string, rel = ''): Promise<string[]> => {
    const entries = await readdir(path.join(root, rel), { withFileTypes: true }).catch(() => []);
    const found = await Promise.all(entries.map((e) => {
      const next = path.posix.join(rel, e.name);
      return e.isDirectory() ? walk(root, next) : [next];
    }));
    return found.flat();
  };
  const plain = async (file: string) => {
    try {
      const raw = await readFile(path.join(storage, file));
      return isEncryptedBackup(raw) ? decryptBackupIfEncrypted(key, raw).toString('utf8') : 'broken';
    } catch {
      return 'broken';
    }
  };
  const rowsOf = async () => ({
    employees: Object.fromEntries(
      (await db.employee.findMany({ where: { employeeCode: { in: EMPLOYEES } } })).map((e) => [e.employeeCode, e.lastName ?? ''])
    ),
    items: Object.fromEntries((await db.item.findMany({ where: { itemCode: { in: ITEMS } } })).map((i) => [i.itemCode, i.name])),
  });
  const clearMasters = async () => {
    await db.inspectionRecord.deleteMany({});
    await db.transaction.deleteMany({});
    await db.loan.deleteMany({});
    await db.employee.deleteMany({});
    await db.item.deleteMany({});
  };
  const freshConfig = () =>
    writeFile(configPath, JSON.stringify({
      version: '1.0',
      storage: { provider: 'local', options: { gmail: { clientId: 'opseq-client', clientSecret: SECRET } } },
      targets: [],
    }));

  const world = {
    db, send, source, storage, configPath, rowsOf,
    /** 同時に保存した直後に呼ぶ。壊れていたら数えて置き直し、対象を模型からも消す。 */
    repairedBrokenFile: async (model: Model) => {
      try {
        JSON.parse(await readFile(configPath, 'utf8'));
        return false;
      } catch {
        countKnown(BROKEN_FILE);
        await freshConfig();
        model.targets = [];
        return true;
      }
    },
    targets: async (): Promise<Target[]> => {
      const out = await send('GET', '/backup/config');
      return out.body.targets.map((t: any) => ({
        spec: SPECS.find((s) => t.kind === kindOf(s) && t.source === source(s)) ?? -1,
        enabled: t.enabled,
        keep: t.retention?.maxBackups ?? null,
        schedule: t.schedule ?? null,
      }));
    },
    files: async () => (await walk(storage)).filter((f) => !f.startsWith('restored/')).sort(),
    writeSource: (spec: number, content: string) => writeFile(source(spec), content),
    reset: async (): Promise<Model> => {
      await rm(storage, { recursive: true, force: true });
      await rm(path.join(dir, 'src'), { recursive: true, force: true });
      await mkdir(storage, { recursive: true });
      await freshConfig();
      await db.backupHistory.deleteMany({});
      await clearMasters();
      for (const file of FILES) await mkdir(path.dirname(path.join(dir, 'src', file)), { recursive: true });
      const sources = ['memo-a', 'memo-b', 'note-c'];
      for (const [spec, content] of sources.entries()) await writeFile(source(spec), content);
      return {
        targets: [], seen: [], sources, backups: [], gone: [], history: [], restored: {},
        employees: {}, items: {}, counter: 0,
      };
    },
    read: async () => {
      const files = await world.files();
      const rows = await db.backupHistory.findMany();
      const listed = await send('GET', '/backup');
      const restored = await walk(path.join(storage, 'restored'));
      const config = JSON.parse(await readFile(configPath, 'utf8'));
      return {
        targets: await world.targets(),
        files: await Promise.all(files.map(async (f) => [f, f.startsWith('file/') ? await plain(f) : (await plain(f)) === 'broken' ? 'broken' : 'csv'])),
        listed: listed.body.backups.map((b: any) => path.posix.normalize(b.path)).filter((f: string) => !f.startsWith('restored/')).sort(),
        history: rows.map((r) => `${r.operationType}:${r.status}:${r.targetKind}`).sort(),
        successWithoutFile: rows
          .filter((r) => r.operationType === 'BACKUP' && r.status === 'COMPLETED' && r.fileStatus === 'EXISTS')
          .map((r) => r.backupPath ?? (r.summary as any)?.path)
          .filter((p) => !files.includes(p)),
        restored: Object.fromEntries(await Promise.all(restored.map(async (f) => [f, await readFile(path.join(storage, 'restored', f), 'utf8')]))),
        sources: await Promise.all([0, 1, 2].map((spec) => readFile(source(spec), 'utf8'))),
        secretKept: config.storage.options.gmail.clientSecret === SECRET,
        ...(await rowsOf()),
      };
    },
    expected: (model: Model) => {
      const files = [...model.backups].sort((a, b) => (a.path < b.path ? -1 : 1));
      return {
        targets: model.targets,
        files: files.map((b) => [b.path, b.broken ? 'broken' : b.spec < 4 ? b.content : 'csv']),
        listed: files.map((b) => b.path),
        history: [...model.history].sort(),
        successWithoutFile: [],
        restored: model.restored,
        sources: model.sources,
        secretKept: true,
        employees: model.employees,
        items: model.items,
      };
    },
    close: async () => {
      await clearMasters();
      await db.backupHistory.deleteMany({});
      await db.authSession.deleteMany({ where: { userId: admin.user.id } }).catch(() => undefined);
      await db.user.delete({ where: { id: admin.user.id } }).catch(() => undefined);
      for (const spy of spies) spy.mockRestore();
      await app.close();
      await rm(dir, { recursive: true, force: true });
      for (const [name, value] of Object.entries(originalEnv)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    },
  } satisfies World<Model> & Record<string, unknown>;
  return world;
}

type W = Awaited<ReturnType<typeof openWorld>>;

const targetBody = (world: W, spec: number, keep: number | null, schedule: string | null, enabled: boolean) => ({
  kind: kindOf(spec),
  source: world.source(spec),
  enabled,
  ...(keep ? { retention: { maxBackups: keep } } : {}),
  ...(schedule ? { schedule } : {}),
});

/** 実行の結果を模型へ写す。世代整理は「その対象の控えだけ」が正しく、ファイル名だけで消していたら数える。 */
const executed = async (world: W, model: Model, out: Out, spec: number, internal: boolean) => {
  const kind = kindOf(spec);
  if (spec === MISSING_FILE) {
    expect(out.status, `決まりH[元が無いのに成功した]`).toBe(422);
    model.history.push(`BACKUP:FAILED:${kind}`);
    return;
  }
  expect(out.status, `決まりH[実行が失敗した]: ${JSON.stringify(out.body)}`).toBe(200);
  const rows = spec === 4 ? model.employees : spec === 5 ? model.items : undefined;
  model.backups.push({
    path: out.body.path, spec, content: spec < 4 ? model.sources[spec]! : '', broken: false,
    ...(rows ? { rows: { ...rows } } : {}),
  });
  model.history.push(`BACKUP:COMPLETED:${kind}`);
  // 同じ対象が2件ある時、内部からの実行は有効な方、手の実行は先頭の設定を使う。
  const keep = model.targets.find((t) => t.spec === spec && (!internal || t.enabled))?.keep;
  if (!keep) return;
  const trim = (same: (b: Backup) => boolean) => {
    const mine = model.backups.filter(same);
    const drop = new Set(mine.slice(0, Math.max(0, mine.length - keep)));
    return model.backups.filter((b) => !drop.has(b));
  };
  const own = trim((b) => b.spec === spec);
  const byName = trim((b) => kindOf(b.spec) === kind && basename(b.spec) === basename(spec));
  const files = await world.files();
  const matches = (list: Backup[]) => list.map((b) => b.path).sort().join() === files.join();
  let kept = own;
  if (!matches(own) && matches(byName)) {
    countKnown(SAME_NAME);
    kept = byName;
  }
  model.gone.push(...model.backups.filter((b) => !kept.includes(b)).map((b) => b.path));
  model.backups = kept;
};

const run = (world: W, model: Model, spec: number, internal: boolean): Op<Model> => {
  const allowed = !internal || model.targets.some((t) => t.spec === spec && t.enabled);
  return {
    told: `${internal ? '内部から' : '手で'}控えを取る(${spec})`,
    once: true,
    send: () => {
      model.counter += 1;
      return world.send('POST', internal ? '/backup/internal' : '/backup', {
        kind: kindOf(spec), source: world.source(spec), metadata: { label: `n${model.counter}` },
      });
    },
    apply: () => 200,
    adopt: async (out, m) => {
      if (!allowed) expect(out.status, '決まりH[対象でない物を内部から実行できた]').toBe(403);
      else await executed(world, m, out, spec, internal);
    },
  };
};

const restore = (world: W, model: Model, v: number[]): Op<Model> | null => {
  if (!model.backups.length) return null;
  const backup = pick(model.backups, v[0]);
  const name = `r${(v[1] ?? 0) % 3}.txt`;
  const kind = kindOf(backup.spec);
  return {
    told: `復元(${backup.spec}${backup.broken ? ' 壊れた控え' : ''})`,
    send: () => world.send('POST', '/backup/restore', {
      backupPath: backup.path, preBackup: false, ...(kind === 'file' ? { destination: name } : {}),
    }),
    apply: (m) => {
      const empty = !!backup.rows && !Object.keys(backup.rows).length;
      if (backup.broken || empty) {
        m.history.push(`RESTORE:FAILED:${kind}`);
        return 400;
      }
      if (kind === 'file') m.restored[name] = backup.content;
      else if (backup.spec === 4) m.employees = { ...backup.rows };
      else m.items = { ...backup.rows };
      m.history.push(`RESTORE:COMPLETED:${kind}`);
      return 200;
    },
  };
};

// 設定を書く操作は solo: 同時に送ると設定全体の上書きになるので、addTwice だけで確かめる。
const index = (model: Model, value: number | undefined) => (value ?? 0) % (model.targets.length + 1);

const kinds: Record<string, Kind<Model, W>> = {
  add: {
    weight: 8,
    op: (world, model, _t, v) => {
      if (model.targets.length >= 6) return null;
      const spec = pick(SPECS, v[0]);
      const keep = pick([null, 1, 2], v[1]);
      const schedule = pick([null, SCHEDULE, 'いつでも'], v[2]);
      const enabled = (v[3] ?? 0) % 4 !== 0;
      return {
        told: `対象を追加(${spec} 世代=${keep} 予定=${schedule})`,
        solo: true,
        send: () => world.send('POST', '/backup/config/targets', targetBody(world, spec, keep, schedule, enabled)),
        apply: (m) => {
          if (schedule === 'いつでも') return 400;
          m.targets.push({ spec, enabled, keep, schedule });
          return 200;
        },
      };
    },
  },
  addFromTemplate: {
    weight: 3,
    op: (world, model, _t, v) => {
      if (model.targets.length >= 6) return null;
      const spec = pick([0, 1, 2, 3], v[0]);
      return {
        told: `ひな形から対象を追加(${spec})`,
        solo: true,
        send: () => world.send('POST', '/backup/config/targets/from-template', {
          templateId: 'api-env-file',
          overrides: { source: world.source(spec), schedule: SCHEDULE, storage: { provider: 'local' }, retention: { maxBackups: 2 } },
        }),
        apply: (m) => {
          if (m.targets.some((t) => t.spec === spec)) return 409;
          m.targets.push({ spec, enabled: true, keep: 2, schedule: SCHEDULE });
          return 200;
        },
      };
    },
  },
  update: {
    weight: 6,
    op: (world, model, _t, v) => {
      const at = index(model, v[0]);
      const change = pick([{ enabled: false }, { enabled: true }, { retention: { maxBackups: 1 } }, { schedule: SCHEDULE }], v[1]);
      return {
        told: `対象を変更(${at} ${JSON.stringify(change)})`,
        solo: true,
        send: () => world.send('PUT', `/backup/config/targets/${at}`, change),
        apply: (m) => {
          const target = m.targets[at];
          if (!target) return 400;
          if ('enabled' in change) target.enabled = change.enabled!;
          if ('retention' in change) target.keep = change.retention!.maxBackups;
          if ('schedule' in change) target.schedule = change.schedule!;
          return 200;
        },
      };
    },
  },
  remove: {
    weight: 4,
    op: (world, model, _t, v) => {
      const at = index(model, v[0]);
      return {
        told: `対象を削除(${at})`,
        solo: true,
        once: true,
        send: () => world.send('DELETE', `/backup/config/targets/${at}`),
        apply: (m) => {
          if (!m.targets[at]) return 400;
          m.targets.splice(at, 1);
          return 200;
        },
      };
    },
  },
  view: {
    weight: 3,
    op: (world, _model, terminal) => ({
      told: `端末${terminal}が対象の一覧を開く`,
      send: () => world.send('GET', '/backup/config'),
      apply: (m) => {
        m.seen[terminal] = structuredClone(m.targets);
        return 200;
      },
    }),
  },
  removeFromView: {
    weight: 3,
    op: (world, model, terminal, v) => {
      const seen = model.seen[terminal];
      if (!seen?.length) return null;
      const at = (v[0] ?? 0) % seen.length;
      return {
        told: `端末${terminal}が開いたままの一覧の${at}番目を削除`,
        once: true,
        solo: true,
        send: () => world.send('DELETE', `/backup/config/targets/${at}`),
        apply: () => 200,
        adopt: async (out, m) => {
          if (!m.targets[at]) {
            expect(out.status, '決まりH[無い番号の削除が成功した]').toBe(400);
            return;
          }
          expect(out.status, '決まりH[削除が失敗した]').toBe(200);
          if (m.targets[at]!.spec !== seen[at]!.spec) countKnown(STALE_INDEX);
          m.targets.splice(at, 1);
        },
      };
    },
  },
  saveAll: {
    weight: 3,
    op: (world) => ({
      told: '設定全体を読んでそのまま保存',
      solo: true,
      send: async () => world.send('PUT', '/backup/config', (await world.send('GET', '/backup/config')).body),
      apply: () => 200,
    }),
  },
  addTwice: {
    weight: 2,
    op: (world, model, _t, v) => {
      if (model.targets.length >= 5) return null;
      const first = pick(SPECS, v[0]);
      const second = pick(SPECS, (v[0] ?? 0) + 1);
      const target = (spec: number): Target => ({ spec, enabled: true, keep: null, schedule: null });
      return {
        told: `対象の追加を同時に2件送る(${first}, ${second})`,
        solo: true,
        once: true,
        send: async () => {
          const outs = await Promise.all([first, second].map((spec) =>
            world.send('POST', '/backup/config/targets', targetBody(world, spec, null, null, true))));
          // 片方の保存が落ちるのは、下の「消える」と同じ扱いにする。
          return { status: 200, body: { statuses: outs.map((o) => o.status) }, headers: {} };
        },
        apply: () => 200,
        adopt: async (out, m) => {
          if (await world.repairedBrokenFile(m)) return;
          const stored = await world.targets();
          const both = [[target(first), target(second)], [target(second), target(first)]].map((pair) => [...m.targets, ...pair]);
          const ok = out.body.statuses.every((s: number) => s === 200) && both.some((list) => JSON.stringify(list) === JSON.stringify(stored));
          if (!ok) {
            countKnown(LOST_ADD);
            const kept = new Set(stored.slice(m.targets.length).map((t) => t.spec));
            expect(stored.slice(0, m.targets.length), '決まりA[同時の追加で前からの対象が変わった]').toEqual(m.targets);
            expect([...kept].every((s) => s === first || s === second), '決まりA[同時の追加で別の対象が増えた]').toBe(true);
          }
          m.targets = stored;
        },
      };
    },
  },
  run: { weight: 12, op: (world, model, _t, v) => run(world, model, pick(SPECS, v[0]), false) },
  runTarget: {
    weight: 8,
    op: (world, model, _t, v) => (model.targets.length ? run(world, model, pick(model.targets, v[0]).spec, false) : null),
  },
  runInternal: {
    weight: 4,
    op: (world, model, _t, v) =>
      run(world, model, (v[1] ?? 0) % 2 && model.targets.length ? pick(model.targets, v[0]).spec : pick(SPECS, v[0]), true),
  },
  restore: { weight: 10, op: (world, model, _t, v) => restore(world, model, v) },
  restoreWithoutDestination: {
    weight: 2,
    op: (world, model, _t, v) => {
      const files = model.backups.filter((b) => b.spec < 4);
      if (!files.length) return null;
      const backup = pick(files, v[0]);
      const destination = pick([undefined, '../escape.txt', '/etc/opseq'], v[1]);
      return {
        told: `復元先なし・外を指す復元(${destination})`,
        send: () => world.send('POST', '/backup/restore', { backupPath: backup.path, ...(destination ? { destination } : {}) }),
        apply: () => 400,
      };
    },
  },
  restoreGone: {
    weight: 2,
    op: (world, model, _t, v) => {
      if (!model.gone.length) return null;
      const gone = pick(model.gone, v[0]);
      const kind = gone.split('/')[0]!;
      return {
        told: `消えた控えを復元(${kind})`,
        once: true,
        solo: true,
        send: async () => {
          const out = await world.send('POST', '/backup/restore', { backupPath: gone, preBackup: false, ...(kind === 'file' ? { destination: 'gone.txt' } : {}) });
          // 既知の不具合は、ファイルが無いことをそのまま返す 500 だけ。
          if (out.status !== 500 || !/ENOENT/.test(JSON.stringify(out.body))) return out;
          countKnown(MISSING_500);
          return { ...out, status: 404 };
        },
        apply: () => 404,
        adopt: async (out, m) => {
          expect(out.status >= 400, '決まりH[消えた控えの復元が成功した]').toBe(true);
          m.history.push(`RESTORE:FAILED:${kind}`);
        },
      };
    },
  },
  dryRun: {
    weight: 2,
    op: (world, model, _t, v) => {
      const files = model.backups.filter((b) => b.spec < 4);
      if (!files.length) return null;
      const backup = pick(files, v[0]);
      return {
        told: '復元の下調べ',
        solo: true,
        send: () => world.send('POST', '/backup/restore/dry-run', { backupPath: backup.path }),
        apply: () => 200,
        adopt: async (out) => {
          expect([out.status, out.body.exists], '決まりH[下調べが控えを見つけない]').toEqual([200, true]);
        },
      };
    },
  },
  corrupt: {
    weight: 2,
    op: (world, model, _t, v) => {
      if (!model.backups.length) return null;
      const backup = pick(model.backups, v[0]);
      return {
        told: '控えのファイルが壊れる',
        solo: true,
        send: async () => {
          // 世代整理はファイルの更新時刻で新旧を決めるので、壊れても時刻は変えない。
          const file = path.join(world.storage, backup.path);
          const { atime, mtime } = await stat(file);
          await writeFile(file, 'こわれた中身');
          await utimes(file, atime, mtime);
          return { status: 200, body: {}, headers: {} };
        },
        apply: (m) => {
          m.backups.find((b) => b.path === backup.path)!.broken = true;
          return 200;
        },
      };
    },
  },
  editSource: {
    weight: 5,
    op: (world, model, _t, v) => {
      const spec = (v[0] ?? 0) % 3;
      const content = `v${(v[1] ?? 0) % 50}`;
      return {
        told: '元のファイルを書き換える',
        solo: true,
        send: async () => {
          await world.writeSource(spec, content);
          return { status: 200, body: {}, headers: {} };
        },
        apply: (m) => {
          m.sources[spec] = content;
          return 200;
        },
      };
    },
  },
  editMaster: {
    weight: 7,
    op: (world, _model, _t, v) => {
      const employee = (v[0] ?? 0) % 2 === 0;
      const code = pick(employee ? EMPLOYEES : ITEMS, v[1]);
      const name = pick(['青木', '井上', null], v[2]);
      return {
        told: `${employee ? '社員' : '工具'}を登録・変更・削除(${code} ${name})`,
        solo: true,
        send: async () => {
          if (employee) {
            if (!name) await world.db.employee.deleteMany({ where: { employeeCode: code } });
            else {
              const data = { lastName: name, firstName: '太郎', displayName: `${name}太郎` };
              await world.db.employee.upsert({ where: { employeeCode: code }, create: { employeeCode: code, ...data }, update: data });
            }
          } else if (!name) await world.db.item.deleteMany({ where: { itemCode: code } });
          else await world.db.item.upsert({ where: { itemCode: code }, create: { itemCode: code, name }, update: { name } });
          return { status: 200, body: {}, headers: {} };
        },
        apply: (m) => {
          const rows = employee ? m.employees : m.items;
          if (name) rows[code] = name;
          else delete rows[code];
          return 200;
        },
      };
    },
  },
};

defineOperationSequences<Model, W>({
  title: 'バックアップの操作の組み合わせ',
  env: {
    seed: process.env.BACKUP_SEQUENCE_SEED,
    runs: process.env.BACKUP_SEQUENCE_RUNS,
    maxCommands: process.env.BACKUP_SEQUENCE_MAX_COMMANDS,
    timeLimit: process.env.BACKUP_SEQUENCE_TIME_LIMIT_MS,
    replay: process.env.BACKUP_SEQUENCE_REPLAY,
  },
  kinds,
  fixed: [
    {
      name: '対象の追加・ひな形・変更・設定全体の保存・削除が残り、不正な指定は何も変えない',
      steps: [
        ['add', [0, 2, 1, 1, 1]],
        ['add', [0, 4, 0, 2, 1]],
        ['addFromTemplate', [0, 2]],
        ['addFromTemplate', [0, 2]],
        ['addFromTemplate', [0, 0]],
        ['update', [0, 1, 0]],
        ['update', [0, 5, 0]],
        ['saveAll', [0]],
        ['remove', [0, 1]],
      ],
    },
    {
      name: '控えを取り、元と社員を変えてから戻すと、指定した物だけが戻る',
      steps: [
        ['editMaster', [0, 0, 0, 0]],
        ['editMaster', [0, 1, 0, 1]],
        ['run', [0, 0]],
        ['run', [0, 4]],
        ['editSource', [0, 0, 7]],
        ['editMaster', [0, 0, 0, 1]],
        ['editMaster', [0, 1, 0, 0]],
        ['restore', [0, 1, 0]],
        ['restore', [0, 0, 0]],
        ['restoreWithoutDestination', [0, 0, 0]],
        ['restoreWithoutDestination', [0, 0, 1]],
        ['dryRun', [0, 0]],
      ],
    },
    {
      name: '失敗した実行と壊れた控えの復元は、成功と記録されない',
      steps: [
        ['run', [0, 3]],
        ['run', [0, 5]],
        ['restore', [0, 0, 0]],
        ['run', [0, 2]],
        ['corrupt', [0, 1]],
        ['restore', [0, 1, 0]],
        ['runInternal', [0, 2, 0]],
        ['add', [0, 2, 0, 0, 1]],
        ['runInternal', [0, 2, 0]],
      ],
    },
    {
      name: '世代整理で消えた控えは復元できない',
      steps: [
        ['add', [0, 2, 1, 0, 1]],
        ['runTarget', [0, 0]],
        ['runTarget', [0, 0]],
        ['restoreGone', [0, 0]],
      ],
      known: [MISSING_500],
    },
    {
      name: '同じ名前のファイル2つの世代整理',
      steps: [
        ['add', [0, 0, 1, 0, 1]],
        ['run', [0, 1]],
        ['run', [0, 0]],
      ],
      known: [SAME_NAME],
    },
    {
      name: '古い一覧からの削除',
      steps: [
        ['add', [0, 0, 0, 0, 1]],
        ['add', [0, 1, 0, 0, 1]],
        ['add', [0, 2, 0, 0, 1]],
        ['view', [1]],
        ['remove', [0, 0]],
        ['removeFromView', [1, 1]],
      ],
      known: [STALE_INDEX],
    },
    {
      name: '対象の追加を同時に2件',
      steps: [['addTwice', [0, 0]]],
      maybe: [LOST_ADD, BROKEN_FILE],
    },
  ],
  open: openWorld,
});
