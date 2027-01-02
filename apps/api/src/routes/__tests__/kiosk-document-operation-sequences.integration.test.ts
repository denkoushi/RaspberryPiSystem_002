/**
 * 要領書（/admin/kiosk-documents、/kiosk/documents）の操作の組み合わせ点検。
 * 2人の管理者の取り込み、有効・無効の切り替え、書誌の保存、削除を混ぜ、毎回の手順のあとに管理の一覧、
 * キオスクの一覧、履歴、保存した PDF の中身が、独立した模型と一致することを確かめる。
 * 画面は動かさず、画面が呼ぶ API を直接呼ぶ。
 *
 * PDF のページ画像化（pdftoppm）は代役を使う。
 * 流さない操作: OCR の再実行と夜の OCR（DGX が要る）、Gmail からの取り込み（Gmail が要る）。
 * 未確認: 組立の手順書の列で使用中の削除の拒否、ページ画像の中身、検索。
 * 結果の行（OPSEQ_RESULT）は operation-sequence-harness.ts が出す。
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';

import fastifyMultipart from '@fastify/multipart';
import Fastify from 'fastify';

import { useFakePdftoppm } from './operation-sequence-fake-pdftoppm.js';
import { defineOperationSequences, pick, countKnown, type Op, type Out, type World } from './operation-sequence-harness.js';
import { isValidKioskDocumentNumber } from '../../services/kiosk-documents/kiosk-document-number.js';

const HISTORY_RACE = '書誌の保存を同時に送ると、変更の履歴が二重に残る';

const FIELDS = [
  'displayTitle', 'confirmedFhincd', 'confirmedDrawingNumber', 'confirmedProcessName', 'confirmedResourceCd',
  'documentCategory', 'confirmedDocumentNumber', 'confirmedSummaryText',
] as const;
/** 変更の履歴に残る欄（文書番号と要約は履歴の対象外）。 */
const TRACKED = FIELDS.slice(0, 6);
type Meta = Record<(typeof FIELDS)[number], string | null>;
type Doc = Meta & { id: string; title: string; enabled: boolean; alive: boolean; history: number };
type Model = { docs: Doc[]; seen: Record<string, Meta> };

/** 本文に印を入れ、保存された中身を区別する。 */
const pdf = (mark: string) => Buffer.from(`%PDF-1.4\n% ${mark}\n`);

async function openWorld() {
  const { prisma: db } = await import('../../lib/prisma.js');
  const { PdfStorage } = await import('../../lib/pdf-storage.js');
  const { registerErrorHandler } = await import('../../plugins/error-handler.js');
  const { registerKioskDocumentRoutes } = await import('../kiosk-documents.js');
  const { createTestUser } = await import('./helpers.js');
  await PdfStorage.initialize();
  const restorePath = await useFakePdftoppm();
  const app = Fastify();
  registerErrorHandler(app);
  await app.register(fastifyMultipart);
  await app.register(async (api) => registerKioskDocumentRoutes(api), { prefix: '/api' });
  const users = [await createTestUser('ADMIN'), await createTestUser('MANAGER')];
  const prefix = `opseq-doc-${randomUUID().slice(0, 8)}`;
  const client = await db.clientDevice.create({ data: { name: prefix, apiKey: prefix } });
  let generation = 0;
  let serial = 0;

  const send = async (terminal: number, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object): Promise<Out> => {
    const out = await app.inject({ method, url: `/api${url}`, headers: { authorization: `Bearer ${users[terminal]!.token}` }, ...(payload ? { payload } : {}) });
    return { status: out.statusCode, body: out.json(), headers: out.headers };
  };
  const upload = async (terminal: number, title: string, filename: string): Promise<Out> => {
    const boundary = `----${prefix}`;
    const head = `--${boundary}\r\nContent-Disposition: form-data; name="title"\r\n\r\n${title}\r\n`
      + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/pdf\r\n\r\n`;
    const out = await app.inject({
      method: 'POST', url: '/api/kiosk-documents',
      headers: { authorization: `Bearer ${users[terminal]!.token}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([Buffer.from(head), pdf(title), Buffer.from(`\r\n--${boundary}--\r\n`)]),
    });
    return { status: out.statusCode, body: out.json(), headers: out.headers };
  };

  const clear = async () => {
    const docs = await db.kioskDocument.findMany({ where: { title: { startsWith: prefix } } });
    for (const doc of docs) await fs.rm(doc.filePath, { force: true });
    await db.kioskDocument.deleteMany({ where: { id: { in: docs.map((d) => d.id) } } });
  };

  const emptyMeta = (title: string): Meta => ({ ...(Object.fromEntries(FIELDS.map((f) => [f, null])) as Meta), displayTitle: title });
  const added = (model: Model, out: Out, title: string) => {
    if (out.status !== 200 || out.body.document.title !== title || out.body.pageUrls.length !== 1) {
      throw new Error(`決まりH[取り込みの応答が違う]: ${out.status} ${JSON.stringify(out.body)}`);
    }
    model.docs.push({ ...emptyMeta(title), id: out.body.document.id, title, enabled: true, alive: true, history: 0 });
  };

  const world = {
    db,
    send,
    upload,
    added,
    title: () => `${prefix}-${generation}-${++serial}`,
    reset: async (): Promise<Model> => {
      await clear();
      generation += 1;
      const model: Model = { docs: [], seen: {} };
      for (let i = 0; i < 2; i++) {
        const title = world.title();
        added(model, await upload(0, title, 'seed.pdf'), title);
      }
      return model;
    },
    read: async (model: Model) => {
      const admin = await send(0, 'GET', '/kiosk-documents?limit=500');
      const kiosk = await app.inject({ method: 'GET', url: '/api/kiosk-documents?limit=500', headers: { 'x-client-key': prefix } });
      if (admin.status !== 200 || kiosk.statusCode !== 200) throw new Error(`決まりD[一覧が読めない]: ${admin.status} ${kiosk.statusCode}`);
      const own = (list: any[]) => list.filter((d) => d.title.startsWith(`${prefix}-${generation}-`)).sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
      const docs = [];
      for (const d of own(admin.body.documents)) {
        const row = await db.kioskDocument.findUniqueOrThrow({ where: { id: d.id } });
        const bytes = await fs.readFile(row.filePath).catch(() => Buffer.alloc(0));
        docs.push({
          ...Object.fromEntries(FIELDS.map((f) => [f, d[f]])),
          id: d.id, title: d.title, enabled: d.enabled, pageCount: d.pageCount,
          history: await db.kioskDocumentMetadataHistory.count({ where: { kioskDocumentId: d.id } }),
          intact: bytes.equals(pdf(d.title)),
        });
      }
      return { docs, kiosk: own(kiosk.json().documents).map((d) => d.id), ids: model.docs.length };
    },
    expected: (model: Model) => {
      const alive = model.docs.filter((d) => d.alive).sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
      return {
        docs: alive.map(({ alive: _alive, ...d }) => ({ ...d, pageCount: 1, intact: true })),
        kiosk: alive.filter((d) => d.enabled).map((d) => d.id),
        ids: model.docs.length,
      };
    },
    close: async () => {
      await clear();
      await restorePath();
      await db.clientDevice.delete({ where: { id: client.id } });
      await db.authSession.deleteMany({ where: { userId: { in: users.map((u) => u.user.id) } } });
      await db.user.deleteMany({ where: { id: { in: users.map((u) => u.user.id) } } });
      await app.close();
      await db.$disconnect();
    },
  };
  return world;
}
type DocWorld = Awaited<ReturnType<typeof openWorld>> & World<Model>;

/** 消した物も含めて対象にし、2度目の削除や消した後の保存も流す。 */
const target = (model: Model, value: number | undefined) => (model.docs.length ? pick(model.docs, value) : undefined);
const differs = (a: Meta, b: Meta) => TRACKED.some((f) => a[f] !== b[f]);

const VALUES: Record<(typeof FIELDS)[number], Array<string | null>> = {
  displayTitle: ['表示名A', '表示名B', null],
  confirmedFhincd: ['FH-1', 'FH-2', null],
  confirmedDrawingNumber: ['DW-1', null],
  confirmedProcessName: ['研削', null],
  confirmedResourceCd: ['R1', null],
  documentCategory: ['要領', '基準', null],
  confirmedDocumentNumber: ['産1-G025AAK', '産2-A1', 'bad-number', null],
  confirmedSummaryText: ['要約A', '要約B', null],
};

defineOperationSequences<Model, DocWorld>({
  title: '要領書の操作の組み合わせ',
  env: {
    seed: process.env.KIOSK_DOCUMENT_SEQUENCE_SEED, runs: process.env.KIOSK_DOCUMENT_SEQUENCE_RUNS, maxCommands: process.env.KIOSK_DOCUMENT_SEQUENCE_MAX_COMMANDS,
    timeLimit: process.env.KIOSK_DOCUMENT_SEQUENCE_TIME_LIMIT_MS, replay: process.env.KIOSK_DOCUMENT_SEQUENCE_REPLAY,
  },
  open: openWorld as unknown as () => Promise<DocWorld>,
  kinds: {
    upload: {
      weight: 2,
      op: (world, _model, terminal) => {
        const title = world.title();
        return {
          told: `取り込み ${title}`,
          send: () => world.upload(terminal, title, `${title}.pdf`),
          apply: () => 200,
          adopt: async (out, model) => world.added(model, out, title),
        };
      },
    },
    doubleUpload: {
      weight: 1,
      op: (world) => {
        const titles = [world.title(), world.title()];
        let outs: Out[] = [];
        return {
          told: `2台で同時に取り込み ${titles.join()}`,
          send: async () => {
            outs = await Promise.all(titles.map((title, i) => world.upload(i, title, 'same.pdf')));
            return outs.find((o) => o.status !== 200) ?? outs[0]!;
          },
          apply: () => 200,
          adopt: async (_out, model) => titles.forEach((title, i) => world.added(model, outs[i]!, title)),
        };
      },
    },
    uploadNotPdf: {
      weight: 1,
      op: (world, _model, terminal) => ({
        told: 'PDF でないファイルの取り込み',
        send: () => world.upload(terminal, world.title(), 'memo.txt'),
        apply: () => 400,
      }),
    },
    enable: {
      weight: 3,
      op: (world, model, terminal, v) => {
        const doc = target(model, v[0]);
        if (!doc) return null;
        const id = doc.id;
        const enabled = (v[1] ?? 0) % 2 === 0;
        return {
          told: `有効=${enabled} ${doc.title}`,
          send: () => world.send(terminal, 'PATCH', `/kiosk-documents/${id}`, { enabled }),
          apply: (m) => {
            const d = m.docs.find((x) => x.id === id)!;
            if (!d.alive) return 404;
            d.enabled = enabled;
            return 200;
          },
        };
      },
    },
    metadata: {
      weight: 4,
      op: (world, model, terminal, v): Op<Model> | null => {
        const doc = target(model, v[0]);
        if (!doc) return null;
        const id = doc.id;
        // 画面は全ての欄を送る。省いた欄は空になる。
        const body = Object.fromEntries(FIELDS.flatMap((f, i) => {
          const value = pick(VALUES[f], v[i + 1]);
          return (v[i + 1] ?? 0) % 7 === 6 ? [] : [[f, value]];
        })) as Partial<Meta>;
        const next = Object.fromEntries(FIELDS.map((f) => [f, body[f] ?? null])) as Meta;
        const invalid = !!next.confirmedDocumentNumber && !isValidKioskDocumentNumber(next.confirmedDocumentNumber);
        const key = randomUUID();
        // 本体は「今の値を読む」と「書いて、読んだ値との差を履歴に残す」の2回に分かれる。
        const read = (m: Model) => {
          const d = m.docs.find((x) => x.id === id)!;
          if (invalid) return 400;
          if (d.alive) m.seen[key] = Object.fromEntries(FIELDS.map((f) => [f, d[f]])) as Meta;
          return d.alive ? 200 : 404;
        };
        const write = (m: Model) => {
          const d = m.docs.find((x) => x.id === id)!;
          const before = m.seen[key];
          delete m.seen[key];
          if (invalid) return 400;
          if (!before || !d.alive) return 404;
          Object.assign(d, next);
          if (differs(before, next)) d.history += 1;
          return 200;
        };
        return {
          told: `書誌の保存 ${doc.title} ${JSON.stringify(body)}`,
          send: () => world.send(terminal, 'PATCH', `/kiosk-documents/${id}/metadata`, body),
          apply: (m) => (read(m), write(m)),
          split: { rule: HISTORY_RACE, phases: [read, write] },
        };
      },
    },
    remove: {
      weight: 2,
      op: (world, model, terminal, v) => {
        const doc = target(model, v[0]);
        if (!doc) return null;
        const id = doc.id;
        return {
          told: `削除 ${doc.title}`,
          send: () => world.send(terminal, 'DELETE', `/kiosk-documents/${id}`),
          apply: (m) => {
            const d = m.docs.find((x) => x.id === id)!;
            if (!d.alive) return 404;
            d.alive = false;
            d.history = 0;
            return 200;
          },
        };
      },
    },
  },
  fixed: [
    {
      name: '取り込み、書誌の保存と再送、無効化、削除と2度目の削除',
      steps: [
        ['upload', [0]], ['metadata', [1, 0, 0, 0, 0, 0, 0, 0, 0, 0]], ['resend', [0]], ['enable', [0, 0, 1]],
        ['uploadNotPdf', [0]], ['doubleUpload', [0]], ['remove', [1, 2]], ['resend', [0]], ['metadata', [0, 2, 1, 1, 1, 1, 1, 1, 2, 1]],
      ],
    },
  ],
});
