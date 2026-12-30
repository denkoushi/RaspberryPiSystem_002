// import-overlap の準備(番号 X1)。API の箱で標準入力から実行し、保存済みの最新の納期エクセルの回を会議日を7日後にした新しい回として反映する。
// 約20件に1件の部品完成日を1日ずらす。秒とロックの山を /tmp/prepare/excel.json に残すだけで、合否は台本が見る(製番などの値は残さない)。
import { writeFile } from 'node:fs/promises';

const only = process.argv.slice(2).filter((a) => /^[A-Z]\d+$/.test(a));
if (only.length && !only.includes('X1')) process.exit(0);

// 高速経路(fastpath)の行は共有の鍵表を使わないので数えない
const LOCKS = 'select coalesce(sum(n),0)::int as total, coalesce(max(n),0)::int as one from (select count(*) as n from pg_locks where not fastpath and pid is distinct from pg_backend_pid() group by pid) t';
const day = (d) => d?.toISOString().slice(0, 10) ?? null;
const results = [];
let prisma;
let limit;
// 失敗の code と短い message。文面には値が混じることがあるので、引用と番号らしい語を伏せて最後の1行だけ
const brief = (e) => {
  const text = String(e?.message ?? e);
  return { code: String(e?.meta?.code ?? text.match(/code: "(\w{5})"/)?.[1] ?? e?.code ?? e?.name),
    message: (text.trim().split('\n').at(-1) ?? '').replace(/(["'`]).*?\1/g, '…').replace(/[A-Za-z0-9_-]*\d[A-Za-z0-9_-]{4,}/g, '…').slice(0, 160) };
};

try {
  ({ prisma } = await import('/app/apps/api/dist/lib/prisma.js'));
  const { applyDScheduleMinutes } = await import('/app/apps/api/dist/services/production-schedule/d-schedule-minutes/apply-d-schedule-minutes.service.js');
  [{ n: limit }] = await prisma.$queryRawUnsafe("select current_setting('max_locks_per_transaction')::int * current_setting('max_connections')::int as n");
  for (const kind of ['D_COMPANY', 'INTERNAL']) {
    const row = { kind, seibans: 0, changed: 0, seconds: null, status: null, peakLocks: 0, samples: 0, missed: 0, limit, error: null };
    results.push(row);
    let timer, sampling;
    try {
      const last = await prisma.productionScheduleDScheduleMinutesImportRun.findFirst({ where: { kind, status: 'SUCCESS' }, orderBy: [{ meetingDate: 'desc' }, { createdAt: 'desc' }] });
      const members = last ? await prisma.productionScheduleDScheduleMinutesKindMembership.findMany({ where: { kind, lastSourceRunId: last.id }, select: { fseiban: true } }) : [];
      const all = await prisma.productionScheduleDScheduleMinutes.findMany({ where: { fseiban: { in: members.map((m) => m.fseiban) } }, orderBy: { fseiban: 'asc' } });
      if (!all.length) { row.error = { code: 'NO_RUN', message: '写しに保存済みの回がない' }; continue; }
      // 別名の行は元の製番の aliasSeibans にまとめる(実物の読み取りと同じ形)
      const has = new Set(all.map((r) => r.fseiban));
      const blocks = all.filter((r) => !(r.isAlias && has.has(r.aliasOf))).map((r, i) => {
        let partsCompleteDate = day(r.partsCompleteDate);
        if (i % 20 === 0 && partsCompleteDate) { partsCompleteDate = day(new Date(r.partsCompleteDate.getTime() + 86400000)); row.changed++; }
        return { seiban: r.fseiban, aliasSeibans: all.filter((a) => a.isAlias && a.aliasOf === r.fseiban).map((a) => a.fseiban), assignees: r.assignees,
          partsCompleteDate, outsourceMarks: r.outsourceMarks, surfaceSendOutDates: r.surfaceSendOutDates, memo: r.memo, sourceRow: r.sourceRow ?? i + 1, rawPartsCompleteText: r.rawPartsCompleteText };
      });
      row.seibans = all.length;
      const meetingDate = day(new Date(last.meetingDate.getTime() + 7 * 86400000));
      timer = setInterval(() => {
        sampling ??= prisma.$queryRawUnsafe(LOCKS).then(([r]) => { row.samples++; row.peakLocks = Math.max(row.peakLocks, r.total); }).catch(() => { row.missed++; }).finally(() => { sampling = undefined; });
      }, 250);
      const t0 = Date.now();
      try {
        const run = await applyDScheduleMinutes({ result: { ok: true, assigneeColumnFound: kind === 'D_COMPANY', meetingDate, blocks, warnings: [] },
          metadata: { gmailMessageId: `import-overlap-${Date.now()}`, kind, subject: '検証台本', filename: '検証台本', receivedAt: new Date() } });
        row.status = run.status;
      } finally { row.seconds = (Date.now() - t0) / 1000; }
    } catch (e) {
      row.error = brief(e);
    } finally {
      clearInterval(timer);
      await sampling;
    }
  }
} catch (e) {
  results.push({ kind: '準備', seibans: 0, changed: 0, seconds: null, status: null, peakLocks: 0, samples: 0, missed: 0, limit, error: brief(e) });
}
for (const r of results) console.log(`${r.kind}: ${r.status ?? r.error?.code} ${r.seconds ?? '-'}s`);
await writeFile('/tmp/prepare/excel.json', JSON.stringify(results));
await prisma?.$disconnect().catch(() => {});
process.exit(0);
