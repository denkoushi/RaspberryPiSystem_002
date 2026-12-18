import { prisma } from '../../lib/prisma.js';

// 名前の伏せ字に使う名簿。並び順で伏せ字の番号が決まるので、使う所はここから読む。
export function loadNameMaskEmployees() {
  return prisma.employee.findMany({ orderBy: { id: 'asc' }, select: { displayName: true, lastName: true, firstName: true } });
}
