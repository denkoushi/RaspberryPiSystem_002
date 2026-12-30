// 検証場の写しには依存せず、試験用タグだけを使う。実在する社員・工具の状態は変えない。
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const only = process.argv.slice(2).filter(a => /^[A-Z]\d+[a-z]?$/.test(a));
const cases = ['K1', 'K2', 'K3', 'K4', 'K10', 'K11', 'K12']
  .filter(id => only.length ? only.includes(id) : id !== 'K2' && id !== 'K3');
if (!cases.length) process.exit(0);

const { prisma } = await import('/app/apps/api/dist/lib/prisma.js');
const uid = () => randomBytes(7).toString('hex').toUpperCase();
const fixtures = {};
for (const id of cases) {
  const itemUid = uid(), employeeUid = uid();
  const name = '検証台本' + itemUid;
  const item = await prisma.item.create({ data: {
    itemCode: itemUid, name, nfcTagUid: itemUid, status: id === 'K2' ? 'MAINTENANCE' : 'AVAILABLE'
  } });
  const employee = await prisma.employee.create({ data: {
    employeeCode: employeeUid, displayName: '検証台本' + employeeUid, nfcTagUid: employeeUid,
    status: id === 'K3' ? 'SUSPENDED' : 'ACTIVE'
  } });
  fixtures[id] = { itemUid, employeeUid, name, itemId: item.id, employeeId: employee.id };
}
await writeFile('/tmp/prepare/assets.json', JSON.stringify(fixtures));
await prisma.$disconnect();
