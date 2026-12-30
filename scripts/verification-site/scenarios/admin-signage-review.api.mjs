// R9 は検証場の写しを読み取り、バックアップの CSV を復元用パーサーに渡す。
// import/restore は呼ばず、CSV 本体や行の値、例外の内容を記録しない。
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire('/app/apps/api/package.json');
const { parse } = require('csv-parse/sync');
const { stringify } = require('csv-stringify/sync');

const ids = process.argv.slice(2).filter(a => /^[A-Z]\d+[a-z]?$/.test(a));
if (ids.length && !ids.includes('R9')) process.exit(0);

const base = '/app/apps/api/dist';
const { prisma } = await import(base + '/lib/prisma.js');
const { CsvBackupTarget } = await import(base + '/services/backup/targets/csv-backup.target.js');
const { EmployeeCsvImporter } = await import(base + '/services/imports/importers/employee.js');
const { ItemCsvImporter, itemCodeSchema } = await import(base + '/services/imports/importers/item.js');
const results = [];
try {
  for (const [type, parser, model] of [['employees', new EmployeeCsvImporter(), prisma.employee], ['items', new ItemCsvImporter(), prisma.item]]) {
    const count = await model.count();
    const target = new CsvBackupTarget(type);
    const csv = await target.createBackup();
    if (type === 'items') {
      const items = await model.findMany({ orderBy: { itemCode: 'asc' }, select: { itemCode: true } });
      const exported = parse(csv, { columns: true });
      const valid = exported.filter(row => itemCodeSchema.safeParse(row.itemCode).success);
      const invalid = count - valid.length;
      if (exported.length !== count || items.some((item, i) => item.itemCode !== exported[i].itemCode)
          || target.info.metadata.invalidItemCodeCount !== invalid) throw new Error('工具の出力行または形式不一致の集計が不正');
      if (invalid > 0) {
        let rejected = false;
        try { await parser.parse(csv, 'backup'); } catch (error) {
          rejected = error.statusCode === 400 && String(error.message).includes('管理番号はTO');
        }
        if (!rejected) throw new Error('工具の非定型番号を復元前に検出できない');
        const rows = valid.length ? await parser.parse(Buffer.from(stringify(valid, { header: true })), 'backup') : [];
        results.push({ type, count, parsed: rows.length, invalid });
        continue;
      }
    }
    try {
      const rows = await parser.parse(csv, 'backup');
      results.push({ type, count, parsed: rows.length });
    } catch (error) {
      // 検証用データの値を出さず、既知の列名と失敗の種類だけを残す。
      const message = String(error.message);
      const columns = ['firstName', 'lastName', 'employeeCode', 'itemCode', 'name', 'status']
        .filter(field => message.includes('"' + field + '"'));
      const reason = message.includes('管理番号はTO') ? 'item-code-format'
        : message.includes('実際のCSVヘッダー') ? 'header' : 'parse';
      results.push({ type, count, parsed: null, status: error.statusCode ?? null, columns, reason });
    }
  }
  fs.writeFileSync('/tmp/prepare/csv-check.json', JSON.stringify(results));
} finally {
  await prisma.$disconnect();
}
