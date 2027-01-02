/**
 * ログイン・セキュリティの操作の組み合わせ点検。
 * ログイン（パスワード違い・二段階認証のコードの有無と使い回し・回数の上限）、更新トークン、ログアウト、管理操作、権限の変更、
 * 二段階認証の有効化と無効化、利用停止、期限切れを混ぜ、毎回の手順のあとに利用者とログインの状態が独立した模型と一致することを確かめる。
 *
 * 流さない操作: 送信元ごとの回数制限（部品を載せない）、トークンそのものの有効期限の経過、二段階認証の必須設定（ADMIN_MFA_REQUIRED）、
 * 二段階認証の有効化・無効化と他の操作の同時実行。利用停止と期限切れは画面にも API にも無いので DB へ直接書く。
 * 結果の行（OPSEQ_RESULT）は operation-sequence-harness.ts が出す。
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import Fastify from 'fastify';
import jwt from 'jsonwebtoken';
import { authenticator } from 'otplib';
import { expect } from 'vitest';

import { defineOperationSequences, pick, type Kind, type Op, type Out, type World } from './operation-sequence-harness.js';

type Role = 'ADMIN' | 'MANAGER' | 'VIEWER';
const ROLES: Role[] = ['ADMIN', 'MANAGER', 'VIEWER'];
const COUNT = 3;
let LIMIT = 0;
const CODES = 3;

type User = { role: Role; active: boolean; mfa: null | { gen: number; used: boolean[] }; fails: number };
type Session = { user: number; alive: boolean; gen: number };
type Token = { session: string; gen: number; mfa: boolean };
type Model = {
  users: User[];
  sessions: Record<string, Session>;
  tokens: Record<string, Token>;
  audit: number;
  /** 確認と確定の間に持ち越す内容。 */
  pending: Record<string, { status: number; used?: boolean[]; gen?: number; write?: boolean }>;
};

const LOGIN_OVERLAP = 'AUTH_KNOWN_1';
const ROLE_RACE = 'AUTH_KNOWN_2';
// 不具合ではなく、数えるだけの重なり方。
const LOGOUT_TWICE = 'AUTH_LOGOUT_TWICE[同じログインの同時ログアウトが両方成功と返る]';

const usable = (m: Model, h: string) => {
  const token = m.tokens[h]!;
  const session = m.sessions[token.session]!;
  return session.alive && m.users[session.user]!.active;
};
const revokeOthers = (m: Model, user: number, keep?: string) => {
  for (const [key, session] of Object.entries(m.sessions)) if (session.user === user && key !== keep) session.alive = false;
};

async function openWorld() {
  const saved = { ...process.env };
  const alertsDir = await mkdtemp(path.join(tmpdir(), 'opseq-auth-'));
  Object.assign(process.env, { ALERTS_DIR: alertsDir, ALERT_WEBHOOK_URL: '', ADMIN_MFA_REQUIRED: 'false' });
  const { prisma: db } = await import('../../lib/prisma.js');
  const { registerErrorHandler } = await import('../../plugins/error-handler.js');
  const { registerAuthRoutes } = await import('../auth.js');
  const { createTestUser } = await import('./helpers.js');
  ({ LOGIN_ATTEMPT_LIMIT: LIMIT } = await import('../../services/auth/login-limit-alert.js'));

  const app = Fastify();
  registerErrorHandler(app);
  await app.register(registerAuthRoutes, { prefix: '/api' });

  const users: Array<{ id: string; username: string; password: string }> = [];
  for (const role of ROLES) {
    const made = await createTestUser(role);
    users.push({ id: made.user.id, username: made.user.username, password: made.password });
  }
  const userIds = users.map((u) => u.id);

  /** 手順の中の呼び名 → 受け取ったトークン。 */
  const got = new Map<string, { accessToken: string; refreshToken: string }>();
  const secrets = new Map<number, string>();
  let counter = 0;

  const post = async (url: string, payload?: object, access?: string, method: 'GET' | 'POST' = 'POST'): Promise<Out> => {
    const out = await app.inject({
      method, url: `/api${url}`,
      ...(access ? { headers: { authorization: `Bearer ${access}` } } : {}),
      ...(payload ? { payload } : {}),
    });
    return { status: out.statusCode, body: out.json(), headers: out.headers };
  };
  const keep = (handle: string, out: Out) => {
    if (out.status === 200 && out.body.accessToken) got.set(handle, { accessToken: out.body.accessToken, refreshToken: out.body.refreshToken });
    return out;
  };
  const sessionId = (key: string) => {
    const token = got.get(key);
    return token ? (jwt.decode(token.accessToken) as { sessionId: string }).sessionId : undefined;
  };
  /** 30秒の区切りの直前はコードが途中で変わるので待つ。 */
  const totp = async (gen: number) => {
    if (authenticator.timeRemaining() <= 2) await new Promise((resolve) => setTimeout(resolve, 2100));
    return authenticator.generate(secrets.get(gen)!);
  };
  const clearRows = async () => {
    await db.authSession.deleteMany({ where: { userId: { in: userIds } } });
    await db.authLoginAttempt.deleteMany({ where: { username: { in: users.map((u) => u.username) } } });
    await db.roleAuditLog.deleteMany({ where: { OR: [{ actorUserId: { in: userIds } }, { targetUserId: { in: userIds } }] } });
    for (const u of users) await db.alert.deleteMany({ where: { type: 'auth-login-limit', message: { contains: u.username } } });
  };

  const world = {
    db, post, keep, got, secrets, users, sessionId, totp,
    next: (prefix: string) => `${prefix}${(counter += 1)}`,
    nextNumber: () => (counter += 1),
    reset: async (): Promise<Model> => {
      await clearRows();
      got.clear();
      secrets.clear();
      for (let i = 0; i < COUNT; i += 1) {
        await db.user.update({
          where: { id: userIds[i] },
          data: { role: ROLES[i], status: 'ACTIVE', mfaEnabled: false, totpSecret: null, totpLastUsedStep: null, mfaBackupCodes: [] },
        });
      }
      return { users: ROLES.map((role) => ({ role, active: true, mfa: null, fails: 0 })), sessions: {}, tokens: {}, audit: 0, pending: {} };
    },
    read: async (model: Model) => {
      const rows = await db.user.findMany({ where: { id: { in: userIds } } });
      const sessions = await db.authSession.findMany({ where: { userId: { in: userIds } } });
      const attempts = await db.authLoginAttempt.findMany({ where: { username: { in: users.map((u) => u.username) } } });
      const now = Date.now();
      const alive = sessions.filter((s) => !s.revokedAt && s.expiresAt.getTime() > now);
      return {
        users: users.map((u) => {
          const row = rows.find((r) => r.id === u.id)!;
          return {
            role: row.role, active: row.status === 'ACTIVE', mfa: row.mfaEnabled, codes: row.mfaBackupCodes.length,
            fails: attempts.find((a) => a.username === u.username)?.count ?? 0,
            live: alive.filter((s) => s.userId === u.id).length,
          };
        }),
        sessions: Object.fromEntries(Object.keys(model.sessions).map((key) => [key, alive.some((s) => s.id === sessionId(key))])),
        audit: await db.roleAuditLog.count({ where: { actorUserId: { in: userIds } } }),
      };
    },
    expected: (model: Model) => ({
      users: model.users.map((u, i) => ({
        role: u.role, active: u.active, mfa: !!u.mfa, codes: u.mfa ? u.mfa.used.filter((used) => !used).length : 0,
        fails: u.fails, live: Object.values(model.sessions).filter((s) => s.user === i && s.alive).length,
      })),
      sessions: Object.fromEntries(Object.entries(model.sessions).map(([key, s]) => [key, s.alive])),
      audit: model.audit,
    }),
    close: async () => {
      await clearRows();
      await db.user.deleteMany({ where: { id: { in: userIds } } });
      await app.close();
      await db.$disconnect();
      await rm(alertsDir, { recursive: true, force: true });
      for (const key of ['ALERTS_DIR', 'ALERT_WEBHOOK_URL', 'ADMIN_MFA_REQUIRED']) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    },
  };
  return world;
}

type AuthWorld = Awaited<ReturnType<typeof openWorld>> & World<Model>;

const ok: Out = { status: 200, body: {}, headers: {} };
const op = (told: string, send: Op<Model>['send'], apply: Op<Model>['apply'], extra: Partial<Op<Model>> = {}): Op<Model> => ({ told, send, apply, ...extra });
const twoPhase = (
  told: string, send: Op<Model>['send'], rule: string, phases: Array<(m: Model) => number>, extra: Partial<Op<Model>> = {}
): Op<Model> => op(told, send, (m) => phases.map((phase) => phase(m)).at(-1)!, { split: { rule, phases }, ...extra });

/** 新しいログインに寄せて選ぶ。 */
const tokenOf = (model: Model, value: number) => {
  const handles = Object.keys(model.tokens);
  if (!handles.length) return null;
  return value % 2 ? handles.at(-1 - (Math.floor(value / 2) % Math.min(3, handles.length)))! : pick(handles, value);
};
const who = (model: Model, h: string) => `利用者${model.sessions[model.tokens[h]!.session]!.user}のログイン${h}`;

const CODE_KINDS = ['totp', 'backup', 'none', 'used', 'old', 'wrong'] as const;

const kinds: Record<string, Kind<Model, AuthWorld>> = {
  login: {
    weight: 8,
    op: (world, model, _terminal, v) => {
      const i = v[0]! % COUNT;
      const wrongPassword = v[1]! % 6 === 5;
      const mfa = model.users[i]!.mfa;
      const kind = mfa ? pick(CODE_KINDS, v[2]) : 'none';
      const index = kind === 'backup' ? mfa!.used.indexOf(false) : kind === 'used' ? mfa!.used.indexOf(true) : 0;
      if (index < 0 || (kind === 'old' && mfa!.gen < 0)) return null;
      const handle = world.next('L');
      const gen = mfa?.gen;
      const send = async () => {
        const code: Record<string, string> = {};
        if (kind === 'totp') {
          await world.db.user.update({ where: { id: world.users[i]!.id }, data: { totpLastUsedStep: null } });
          code.totpCode = await world.totp(gen!);
        }
        if (kind === 'wrong') code.totpCode = '000000x';
        if (kind === 'backup' || kind === 'used') code.backupCode = `c${gen}-${index}`;
        if (kind === 'old') code.backupCode = `c0-${index}`;
        return world.keep(handle, await world.post('/auth/login', {
          username: world.users[i]!.username, password: wrongPassword ? 'wrong-password' : world.users[i]!.password, ...code,
        }));
      };
      // 本体の順に分ける: 回数を数える、利用者を読んで合否を決める、予備コードを消し込む、ログインを作る。
      const reserve = (m: Model) => {
        const user = m.users[i]!;
        if (user.fails >= LIMIT) return (m.pending[handle] = { status: 429 }).status;
        user.fails += 1;
        return (m.pending[handle] = { status: 0 }).status;
      };
      const check = (m: Model) => {
        if (m.pending[handle]!.status === 429) return 429;
        const user = m.users[i]!;
        const passes = !user.mfa
          || (user.mfa.gen === gen && (kind === 'totp' || (kind === 'backup' && !user.mfa.used[index])));
        const status = !wrongPassword && user.active && passes ? 200 : 401;
        const used = status === 200 && user.mfa && kind === 'backup' ? user.mfa.used.map((u, at) => u || at === index) : undefined;
        m.pending[handle] = { status, used, gen: user.mfa?.gen };
        return status;
      };
      const consume = (m: Model) => {
        const pending = m.pending[handle]!;
        const user = m.users[i]!;
        if (pending.used && user.mfa && user.mfa.gen === pending.gen) user.mfa.used = pending.used;
        return pending.status;
      };
      const commit = (m: Model) => {
        const pending = m.pending[handle]!;
        delete m.pending[handle];
        if (pending.status !== 200) return pending.status;
        m.users[i]!.fails = 0;
        m.sessions[handle] = { user: i, alive: true, gen: 0 };
        m.tokens[handle] = { session: handle, gen: 0, mfa: pending.gen !== undefined };
        return 200;
      };
      return twoPhase(
        `利用者${i}のログイン${handle}(${wrongPassword ? 'パスワード違い' : 'パスワード正しい'}・コード=${kind})`,
        send, LOGIN_OVERLAP, [reserve, check, consume, commit], { once: true, solo: kind === 'totp' }
      );
    },
  },
  totpTwice: {
    weight: 2,
    op: (world, model, _terminal, v) => {
      const i = v[0]! % COUNT;
      const mfa = model.users[i]!.mfa;
      if (!mfa || !model.users[i]!.active || model.users[i]!.fails > 0) return null;
      const handles = [world.next('L'), world.next('L')];
      const together = v[1]! % 2 === 0;
      return op(`利用者${i}が同じ認証コードで2回ログイン(${together ? '同時' : '続けて'})`, async () => {
        await world.db.user.update({ where: { id: world.users[i]!.id }, data: { totpLastUsedStep: null } });
        const totpCode = await world.totp(mfa.gen);
        const login = async (handle: string) => world.keep(handle, await world.post('/auth/login', {
          username: world.users[i]!.username, password: world.users[i]!.password, totpCode,
        }));
        const outs = together ? await Promise.all(handles.map(login)) : [await login(handles[0]!), await login(handles[1]!)];
        return { ...ok, body: { statuses: outs.map((o) => o.status) } };
      }, () => 200, {
        solo: true, once: true,
        adopt: async (out, m) => {
          const statuses = out.body.statuses as number[];
          expect([...statuses].sort(), `決まりT[同じ認証コードが2回使える]: 利用者${i}`).toEqual([200, 401]);
          const handle = handles[statuses.indexOf(200)]!;
          m.sessions[handle] = { user: i, alive: true, gen: 0 };
          m.tokens[handle] = { session: handle, gen: 0, mfa: true };
          // 失敗の回数は、成功が後なら消え、失敗が後なら残る。
          m.users[i]!.fails = (await world.db.authLoginAttempt.findUnique({ where: { username: world.users[i]!.username } }))?.count ?? 0;
          expect(m.users[i]!.fails, `決まりA[失敗の回数が合わない]: 利用者${i}`).toBeLessThanOrEqual(1);
        },
      });
    },
  },
  hammer: {
    weight: 1,
    op: (world, _model, _terminal, v) => {
      const i = v[0]! % COUNT;
      return op(`利用者${i}が違うパスワードを${LIMIT}回`, async () => {
        let last = ok;
        for (let n = 0; n < LIMIT; n += 1) last = await world.post('/auth/login', { username: world.users[i]!.username, password: 'wrong-password' });
        return { ...ok, body: { last: last.status } };
      }, (m) => {
        m.users[i]!.fails = LIMIT;
        return 200;
      }, { solo: true });
    },
  },
  refresh: {
    weight: 5,
    op: (world, model, _terminal, v) => {
      const h = tokenOf(model, v[0]!);
      if (!h) return null;
      const handle = world.next('R');
      return op(`${who(model, h)}を更新して${handle}`, async () =>
        world.keep(handle, await world.post('/auth/refresh', { refreshToken: world.got.get(h)?.refreshToken ?? 'none' })), (m) => {
        const token = m.tokens[h]!;
        const session = m.sessions[token.session]!;
        const user = m.users[session.user]!;
        if (!user.active || (user.mfa && !token.mfa) || !session.alive) return 401;
        // 使い終わった更新トークンを使うと、そのログインごと無効になる。
        if (token.gen !== session.gen) {
          session.alive = false;
          return 401;
        }
        session.gen += 1;
        m.tokens[handle] = { session: token.session, gen: session.gen, mfa: !!user.mfa };
        return 200;
      });
    },
  },
  logout: {
    weight: 3,
    op: (world, model, _terminal, v) => {
      const h = tokenOf(model, v[0]!);
      if (!h) return null;
      // 認証の確認と失効は別々に進むので、同時に2回送ると両方が成功と返ることがある。失効した後の状態は同じ。
      let allowed = false;
      return twoPhase(`${who(model, h)}がログアウト`, () => world.post('/auth/logout', undefined, world.got.get(h)!.accessToken), LOGOUT_TWICE, [
        (m) => {
          allowed = usable(m, h);
          return allowed ? 200 : 401;
        },
        (m) => {
          if (!allowed) return 401;
          m.sessions[m.tokens[h]!.session]!.alive = false;
          return 200;
        },
      ]);
    },
  },
  admin: {
    weight: 4,
    op: (world, model, _terminal, v) => {
      const h = tokenOf(model, v[0]!);
      if (!h) return null;
      return op(`${who(model, h)}が管理の記録を見る`, () => world.post('/auth/role-audit', undefined, world.got.get(h)!.accessToken, 'GET'), (m) => {
        if (!usable(m, h)) return 401;
        return m.users[m.sessions[m.tokens[h]!.session]!.user]!.role === 'ADMIN' ? 200 : 403;
      });
    },
  },
  role: {
    weight: 4,
    op: (world, model, _terminal, v) => {
      const h = tokenOf(model, v[0]!);
      if (!h) return null;
      const target = v[1]! % COUNT;
      const role = pick(ROLES, v[2]);
      const wrongPassword = v[3]! % 6 === 5;
      const key = world.next('P');
      const actor = model.sessions[model.tokens[h]!.session]!.user;
      const check = (m: Model) => {
        const status = !usable(m, h) ? 401 : m.users[actor]!.role !== 'ADMIN' ? 403 : wrongPassword ? 401 : 200;
        m.pending[key] = { status, write: m.users[target]!.role !== role };
        return status;
      };
      const commit = (m: Model) => {
        const pending = m.pending[key]!;
        delete m.pending[key];
        if (pending.status !== 200 || !pending.write) return pending.status;
        m.users[target]!.role = role;
        m.audit += 1;
        revokeOthers(m, target, target === actor ? m.tokens[h]!.session : undefined);
        return 200;
      };
      return twoPhase(
        `${who(model, h)}が利用者${target}を${role}に${wrongPassword ? '(パスワード違い)' : ''}`,
        () => world.post(`/auth/users/${world.users[target]!.id}/role`,
          { currentPassword: wrongPassword ? 'wrong-password' : world.users[actor]!.password, role }, world.got.get(h)!.accessToken),
        ROLE_RACE, [check, commit]
      );
    },
  },
  enableMfa: {
    weight: 4,
    op: (world, model, _terminal, v) => {
      const h = tokenOf(model, v[0]!);
      if (!h) return null;
      const key = model.tokens[h]!.session;
      const actor = model.sessions[key]!.user;
      const mfa = model.users[actor]!.mfa;
      const current = mfa ? pick(['totp', 'backup', 'none', 'wrong'] as const, v[1]) : 'none';
      const index = current === 'backup' ? mfa!.used.indexOf(false) : 0;
      if (index < 0) return null;
      const wrongPassword = v[2]! % 8 === 7;
      const wrongCode = v[3]! % 8 === 7;
      const gen = world.nextNumber();
      const handle = world.next('M');
      world.secrets.set(gen, authenticator.generateSecret());
      return op(`${who(model, h)}が二段階認証を有効に(いまのコード=${current}${wrongPassword ? '・パスワード違い' : ''}${wrongCode ? '・新しいコード違い' : ''})`, async () =>
        world.keep(handle, await world.post('/auth/mfa/activate', {
          password: wrongPassword ? 'wrong-password' : world.users[actor]!.password,
          ...(current === 'totp' ? { currentCode: await world.totp(mfa!.gen) } : {}),
          ...(current === 'backup' ? { currentBackupCode: `c${mfa!.gen}-${index}` } : {}),
          ...(current === 'wrong' ? { currentCode: '000000x' } : {}),
          secret: world.secrets.get(gen),
          code: wrongCode ? '000000x' : await world.totp(gen),
          backupCodes: Array.from({ length: CODES }, (_, at) => `c${gen}-${at}`),
        }, world.got.get(h)!.accessToken)), (m) => {
        if (!usable(m, h)) return 401;
        const user = m.users[actor]!;
        if (user.role === 'VIEWER') return 403;
        if (wrongPassword) return 401;
        if (user.mfa && (current === 'none' || current === 'wrong')) return 401;
        if (wrongCode) return 400;
        user.mfa = { gen, used: Array(CODES).fill(false) };
        revokeOthers(m, actor, key);
        const session = m.sessions[key]!;
        session.gen += 1;
        m.tokens[handle] = { session: key, gen: session.gen, mfa: true };
        return 200;
      }, { once: true, solo: true });
    },
  },
  disableMfa: {
    weight: 2,
    op: (world, model, _terminal, v) => {
      const h = tokenOf(model, v[0]!);
      if (!h) return null;
      const key = model.tokens[h]!.session;
      const actor = model.sessions[key]!.user;
      const wrongPassword = v[1]! % 6 === 5;
      return op(`${who(model, h)}が二段階認証を無効に${wrongPassword ? '(パスワード違い)' : ''}`,
        () => world.post('/auth/mfa/disable', { password: wrongPassword ? 'wrong-password' : world.users[actor]!.password }, world.got.get(h)!.accessToken), (m) => {
          if (!usable(m, h)) return 401;
          if (wrongPassword) return 401;
          m.users[actor]!.mfa = null;
          revokeOthers(m, actor, key);
          return 200;
        }, { solo: true });
    },
  },
  status: {
    weight: 2,
    op: (world, _model, _terminal, v) => {
      const i = v[0]! % COUNT;
      const active = v[1]! % 2 === 0;
      return op(`利用者${i}を${active ? '利用再開' : '利用停止'}`, async () => {
        await world.db.user.update({ where: { id: world.users[i]!.id }, data: { status: active ? 'ACTIVE' : 'DISABLED' } });
        return ok;
      }, (m) => {
        // 利用停止にした時点で、DB の仕組みがその人のログインを全て無効にする。
        if (m.users[i]!.active && !active) revokeOthers(m, i);
        m.users[i]!.active = active;
        return 200;
      });
    },
  },
  expire: {
    weight: 1,
    op: (world, model, _terminal, v) => {
      const h = tokenOf(model, v[0]!);
      if (!h) return null;
      const key = model.tokens[h]!.session;
      return op(`${who(model, h)}の期限が切れる`, async () => {
        await world.db.authSession.updateMany({ where: { id: world.sessionId(key)! }, data: { expiresAt: new Date(Date.now() - 1000) } });
        return ok;
      }, (m) => {
        m.sessions[key]!.alive = false;
        return 200;
      });
    },
  },
};

// 手順の値は [端末, 引数...]。login は [利用者, パスワード, コード]、tokenOf の 1 は直近、3 はその1つ前。
defineOperationSequences<Model, AuthWorld>({
  title: 'ログインと権限の操作の組み合わせ',
  env: {
    seed: process.env.AUTH_SEQUENCE_SEED, runs: process.env.AUTH_SEQUENCE_RUNS,
    maxCommands: process.env.AUTH_SEQUENCE_MAX_COMMANDS, timeLimit: process.env.AUTH_SEQUENCE_TIME_LIMIT_MS,
    replay: process.env.AUTH_SEQUENCE_REPLAY,
  },
  open: openWorld as unknown as () => Promise<AuthWorld>,
  kinds,
  fixed: [
    {
      name: '更新、使い終わった更新トークン、ログアウト、期限切れ',
      steps: [
        ['login', [0, 0, 0, 0]], ['admin', [0, 1]], ['refresh', [0, 1]], ['logout', [0, 1]], ['refresh', [0, 1]], ['admin', [0, 1]], ['logout', [0, 1]],
        ['login', [0, 0, 0, 0]], ['refresh', [0, 1]], ['refresh', [0, 3]], ['admin', [0, 1]], ['refresh', [0, 1]],
        ['login', [0, 0, 0, 0]], ['expire', [0, 1]], ['admin', [0, 1]], ['refresh', [0, 1]],
      ],
    },
    {
      name: '権限の無い人の管理操作、権限の変更でログインが切れる、利用停止、回数の上限',
      steps: [
        ['login', [0, 2, 0, 0]], ['admin', [0, 1]], ['role', [0, 1, 2, 0, 0]], ['login', [0, 0, 0, 0]], ['role', [0, 1, 2, 0, 5]], ['role', [0, 1, 2, 1, 0]],
        ['refresh', [0, 3]], ['admin', [0, 3]], ['status', [0, 0, 1]], ['admin', [0, 1]], ['login', [0, 0, 0, 0]], ['status', [0, 0, 0]],
        ['hammer', [0, 1]], ['login', [0, 1, 0, 0]], ['login', [0, 2, 5, 0]],
      ],
    },
    {
      name: '二段階認証の有効化、コードなし・使い回し、無効化',
      steps: [
        ['login', [0, 0, 0, 0]], ['login', [0, 0, 0, 0]], ['enableMfa', [0, 1, 0, 0, 0]], ['refresh', [0, 5]], ['admin', [0, 1]],
        ['login', [0, 0, 0, 2]], ['login', [0, 0, 0, 5]], ['login', [0, 0, 0, 1]], ['login', [0, 0, 0, 3]], ['login', [0, 0, 0, 0]],
        ['totpTwice', [0, 0, 0]], ['totpTwice', [0, 0, 1]], ['enableMfa', [0, 1, 2, 0, 0]], ['enableMfa', [0, 1, 1, 0, 0]], ['login', [0, 0, 0, 4]],
        ['disableMfa', [0, 1, 0]], ['login', [0, 0, 0, 0]],
      ],
    },
    {
      name: 'ログインの重なり',
      steps: [['login', [0, 0, 0, 0]], ['enableMfa', [0, 1, 0, 0, 0]], ['together', [0, 0, 0, 0, 55, 0, 0, 1]]],
      maybe: [LOGIN_OVERLAP],
    },
    {
      name: '権限変更の重なり',
      steps: [['login', [0, 0, 0, 0]], ['role', [0, 1, 1, 0, 0]], ['login', [0, 1, 0, 0]], ['together', [0, 6, 0, 1, 17, 1, 0, 2, 0]]],
      maybe: [ROLE_RACE],
    },
  ],
});
