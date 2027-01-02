/**
 * 操作の組み合わせ点検の共通の実行部分。各領域は「操作」と「独立した模型」だけを書く。
 *
 * 毎回の手順のあとに、保存された内容を読み直して模型と比べる（決まりA）。断られる操作は模型を変えないので、
 * 同じ比較が「断られた操作がデータを変えない」の確認になる。サーバーエラーは決まりZ、想定と違う応答は決まりH。
 * 全領域共通の手順: resend（直前の操作をそのまま再送）、together（2台の操作を同時に送り、どちらかの順に
 * 処理した結果と一致することを確かめる。一致しなければ決まりP）。
 * 結果の行（OPSEQ_RESULT）の形は scripts/operation_sequences/cli.py が読む。
 */
import { isDeepStrictEqual } from 'node:util';

import * as fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

import type { AsyncCommand } from 'fast-check';

export type Out = { status: number; body: any; headers: Record<string, unknown> };
export type Op<M> = {
  told: string;
  send: () => Promise<Out>;
  /** 模型へ反映し、想定する応答の番号を返す。 */
  apply: (model: M) => number;
  /** 結果を前もって決められない操作。応答を見て模型へ写し、結果の条件も確かめる。 */
  adopt?: (out: Out, model: M) => Promise<void>;
  /** 再送しない（1回ごとに状態が反転する操作など）。 */
  once?: boolean;
  /** 本体が2回に分けて確定する操作。同時に送ると、間に他の操作が入った結果も rule として数える。 */
  split?: { rule: string; phases: Array<(model: M) => number> };
  /** 他の操作と同時には送らない。 */
  solo?: boolean;
};
export type World<M> = {
  reset: () => Promise<M>;
  /** 保存された内容を読み直す。 */
  read: (model: M) => Promise<unknown>;
  expected: (model: M) => unknown;
  close: () => Promise<void>;
};
export type Kind<M, W> = { weight: number; op: (world: W, model: M, terminal: number, values: number[]) => Op<M> | null };
export type Step = [string, number[]];

const positive = (raw: string | undefined, fallback: number) => {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};

/** 2つの操作の区切りを、それぞれの中の順を保って並べた全ての順。 */
const interleave = <T>(x: T[], y: T[]): T[][] =>
  !x.length || !y.length
    ? [[...x, ...y]]
    : [...interleave(x.slice(1), y).map((rest) => [x[0]!, ...rest]), ...interleave(x, y.slice(1)).map((rest) => [y[0]!, ...rest])];

export const pick = <T>(list: readonly T[], value: number | undefined): T => list[(value ?? 0) % list.length]!;

const known: Record<string, number> = {};
/** 見つけた不具合・注意点。落とさずに数える。 */
export const countKnown = (rule: string) => {
  known[rule] = (known[rule] ?? 0) + 1;
};

const emit = (result: unknown) => process.stdout.write(`\nOPSEQ_RESULT ${JSON.stringify(result)}\n`);
const describeFailure = (error: unknown, steps: Step[]) => {
  const message = error instanceof Error ? error.message : String(error);
  const rule = message.match(/決まり[^[\s]*\[[^\]]+\]/)?.[0] ?? message.split('\n')[0]!.replace(/[0-9a-f-]{8,}|\d+/gi, '#').slice(0, 120);
  return { rule, message: message.slice(0, 600), steps };
};
const isDefect = (error: unknown, steps: Step[]) =>
  steps.length > 0 && error instanceof Error && (['TypeError', 'RangeError', 'ReferenceError'].includes(error.name) || error.message.includes('決まり'));

export function defineOperationSequences<M, W extends World<M>>(options: {
  title: string;
  env: { seed?: string; runs?: string; maxCommands?: string; timeLimit?: string; replay?: string };
  kinds: Record<string, Kind<M, W>>;
  /** maybe は、同時に送った2件が重なった回にだけ出る既知の不具合(順に処理された回は出ないのが正しい)。 */
  fixed: Array<{ name: string; steps: Step[]; known?: string[]; maybe?: string[] }>;
  open: (databaseUrl: string) => Promise<W>;
  /** 決まった手順1件の時間の上限(ミリ秒)。CI は手元より大幅に遅い。 */
  fixedTimeout?: number;
  /** 同時に送った片方が、何も保存せずに 500番台で落ちる既知の不具合。当てはまれば rule を返す。 */
  conflict?: (out: Out) => string | null;
}) {
  const SEED = positive(options.env.seed, 20270102);
  const RUNS = positive(options.env.runs, 100);
  const MAX_COMMANDS = positive(options.env.maxCommands, 30);
  const TIME_LIMIT_MS = positive(options.env.timeLimit, 240_000);
  const REPLAY: Array<{ id: string; steps: Step[] }> | undefined = options.env.replay ? JSON.parse(options.env.replay) : undefined;
  const names = Object.keys(options.kinds);
  // 重み0は決まった手順だけで使う。
  const concurrent = names.filter((name) => options.kinds[name]!.weight > 0);
  const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
  const stats = { runs: 0, saves: 0, commands: {} as Record<string, number>, refused: 0 };

  describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))(options.title, () => {
    const originalDatabaseUrl = process.env.DATABASE_URL;
    let world: W;

    beforeAll(async () => {
      process.env.DATABASE_URL = url;
      world = await options.open(url!);
    }, 60000);

    afterAll(async () => {
      await world?.close();
      process.env.DATABASE_URL = originalDatabaseUrl;
    }, 60000);

    class Run {
      readonly executed: Step[] = [];
      outcomes = '';
      private last: Op<M> | undefined;
      constructor(public model: M) {}

      private judge(out: Out, told: string) {
        if (out.status >= 500) throw new Error(`決まりZ[サーバーエラー]: ${told} ${out.status} ${JSON.stringify(out.body)}`);
        if (out.status < 300) stats.saves += 1;
        else stats.refused += 1;
      }

      private async verify(told: string) {
        expect(await world.read(this.model), `決まりA[保存された内容が操作と違う]: ${told}`).toEqual(world.expected(this.model));
      }

      private async single(op: Op<M>) {
        const out = await op.send();
        this.judge(out, op.told);
        if (op.adopt) await op.adopt(out, this.model);
        else {
          const expected = op.apply(this.model);
          if (out.status !== expected) {
            throw new Error(`決まりH[応答が想定と違う]: ${op.told} 想定=${expected} 実際=${out.status} ${JSON.stringify(out.body)}`);
          }
        }
        await this.verify(op.told);
      }

      private async together(values: number[]): Promise<boolean> {
        const build = (terminal: number, at: number) =>
          options.kinds[pick(concurrent, values[at])]!.op(world, this.model, terminal, values.slice(at + 1).concat(values.slice(0, at + 1)));
        const a = build(0, 0);
        const b = build(1, 3);
        if (!a || !b || a.adopt || b.adopt || a.solo || b.solo) return false;
        const phases = [a, b].map((op, side) => (op.split?.phases ?? [op.apply]).map((apply) => ({ side, apply })));
        // 片方ずつ順に処理した順を先に、間に割り込む順をあとに調べる。
        const serial = (order: Array<{ side: number }>) => order.filter((p, i) => i > 0 && p.side !== order[i - 1]!.side).length <= 1;
        const orders = interleave(phases[0]!, phases[1]!).sort((x, y) => Number(serial(y)) - Number(serial(x)));
        const candidates = orders.map((order) => {
          const model = structuredClone(this.model);
          const statuses: number[] = [];
          for (const phase of order) statuses[phase.side] = phase.apply(model);
          return { model, statuses, serial: serial(order) };
        });
        const told = `同時(${a.told} / ${b.told})`;
        const outs = await Promise.all([a.send(), b.send()]);
        const lost = outs.findIndex((out) => out.status >= 500 && options.conflict?.(out));
        if (lost >= 0) {
          // 落ちた側は何も残さず、もう片方だけが保存されていること。
          const winner = outs[1 - lost]!;
          this.judge(winner, told);
          const model = structuredClone(this.model);
          if (winner.status === [a, b][1 - lost]!.apply(model) && isDeepStrictEqual(await world.read(model), world.expected(model))) {
            stats.refused += 1;
            this.model = model;
            countKnown(options.conflict!(outs[lost]!)!);
            return true;
          }
        }
        outs.forEach((out) => this.judge(out, told));
        const statuses = outs.map((out) => out.status);
        for (const candidate of candidates) {
          if (isDeepStrictEqual(statuses, candidate.statuses) && isDeepStrictEqual(await world.read(candidate.model), world.expected(candidate.model))) {
            this.model = candidate.model;
            if (!candidate.serial) countKnown((a.split ?? b.split)!.rule);
            return true;
          }
        }
        throw new Error(
          `決まりP[同時の送信がどちらの順の結果にもならない]: ${told} 応答=${statuses} ${JSON.stringify(outs.map((o) => o.body))} 想定=${candidates.map((c) => c.statuses.join('/'))} 保存=${JSON.stringify(await world.read(this.model))}`
        );
      }

      async step([kind, values]: Step) {
        const terminal = (values[0] ?? 0) % 2;
        this.executed.push([kind, values]);
        let ran: boolean;
        if (kind === 'together') {
          ran = await this.together(values.slice(1));
        } else {
          const op = kind === 'resend' ? (this.last?.once ? null : this.last) : options.kinds[kind]!.op(world, this.model, terminal, values.slice(1));
          ran = !!op;
          if (op) {
            await this.single(op);
            this.last = op;
          }
        }
        if (ran) stats.commands[kind] = (stats.commands[kind] ?? 0) + 1;
        else this.executed.pop();
        this.outcomes += ran ? 'o' : '-';
      }
    }

    const play = async (run: (t: Run) => Promise<void>) => {
      const model = await world.reset();
      const t = new Run(model);
      stats.runs += 1;
      await run(t);
      return t;
    };

    class Command implements AsyncCommand<object, Run> {
      constructor(readonly step: Step) {}
      check = () => true;
      run = async (_model: object, real: Run) => real.step(this.step);
      toString = () => `${this.step[0]}(${this.step[1].join()})`;
      [fc.cloneMethod] = () => new Command(this.step);
    }

    it.skipIf(REPLAY).each(options.fixed)(
      '決まった手順: $name',
      async ({ steps, known: expectedKnown = [], maybe = [] }) => {
        const before = { ...known };
        const t = await play(async (r) => {
          for (const step of steps) await r.step(step);
        });
        expect(t.outcomes).toBe('o'.repeat(steps.length));
        const added = Object.keys(known).filter((k) => known[k]! > (before[k] ?? 0));
        expect(added.filter((k) => !maybe.includes(k)).sort()).toEqual([...expectedKnown].sort());
      },
      options.fixedTimeout ?? 120000
    );

    it.skipIf(REPLAY)(
      'ランダムな操作の並び',
      async () => {
        let last: { steps: Step[]; error: unknown } | undefined;
        let other: unknown;
        let active: Promise<unknown> | undefined;
        let interrupted = false;
        const weighted: Array<[string, number]> = [
          ...names.map((name) => [name, options.kinds[name]!.weight] as [string, number]),
          ['resend', 3],
          ['together', 3],
        ];
        const arbs = weighted.flatMap(([kind, weight]) => {
          const arb = fc.array(fc.nat(239), { minLength: 10, maxLength: 10 }).map((values) => new Command([kind, values]));
          return Array.from({ length: weight }, () => arb);
        });
        try {
          ({ interrupted } = await fc.check(
            fc.asyncProperty(fc.commands(arbs, { maxCommands: MAX_COMMANDS, size: 'max' }), (commands) => {
              const running = play(async (t) => {
                try {
                  await fc.asyncModelRun(() => ({ model: {}, real: t }), commands);
                } catch (error) {
                  const steps = [...t.executed];
                  if (!isDefect(error, steps)) other = error;
                  else if (!last || steps.length <= last.steps.length) last = { steps, error };
                  throw error;
                }
              }).then(
                () => undefined,
                (error: unknown) => {
                  if (!last && !other) other = error;
                  throw error;
                }
              );
              active = running;
              return running;
            }),
            { numRuns: RUNS, seed: SEED, interruptAfterTimeLimit: TIME_LIMIT_MS, markInterruptAsFailure: false, endOnFailure: false }
          ));
        } finally {
          await active?.catch(() => undefined);
          emit({
            type: 'random', seed: SEED, runs: stats.runs, saves: stats.saves, commands: stats.commands, refused: stats.refused,
            known, interrupted,
            failure: last ? describeFailure(last.error, last.steps) : null,
            error: other ? String(other instanceof Error ? other.message : other).slice(0, 600) : null,
          });
        }
        if (last) throw last.error;
        if (other) throw other;
      },
      900000
    );

    it.skipIf(!REPLAY)(
      '渡された手順の再生',
      async () => {
        for (const { id, steps } of REPLAY ?? []) {
          try {
            await play(async (t) => {
              for (const step of steps) await t.step(step);
            });
            emit({ type: 'replay', id, ok: true });
          } catch (error) {
            const { rule, message } = describeFailure(error, steps);
            emit(isDefect(error, steps) ? { type: 'replay', id, ok: false, rule, message } : { type: 'replay', id, error: message });
          }
        }
      },
      900000
    );
  });
}
