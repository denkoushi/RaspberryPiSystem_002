// planning-board-review の B14 の準備。API の箱で標準入力から実行する。写しにはパレットが無いので、試験用のカメラ・コマ・物・検出を作る。
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import sharp from 'sharp';

const only = process.argv.slice(2).filter(a => /^[A-Z]\d+[a-z]?$/.test(a));
if (only.length && !only.includes('B14')) process.exit(0);

const { prisma } = await import('/app/apps/api/dist/lib/prisma.js');
const { getFileStorageRuntime } = await import('/app/apps/api/dist/services/file-storage/file-storage-runtime.js');
const { palletFrameKey } = await import('/app/apps/api/dist/services/pallet-tracking/pallet-tracking-storage.js');

const existing = await prisma.palletTrackingCamera.findFirst({ select: { addressCiphertext: true } });
const camera = await prisma.palletTrackingCamera.create({ data: {
  name: '検証台本' + randomUUID().slice(0, 8), sourceKind: 'http_jpeg', enabled: false, addressCiphertext: existing?.addressCiphertext ?? 'x',
} });
// 画面の時間帯の終わりは30秒の区切りに切り下がるので1分前にする。端数があると画面の秒の引き算でコマより前になるので、ちょうどの秒にする
const capturedAt = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
const frameId = randomUUID();
const fileKey = palletFrameKey(capturedAt, frameId);
const bytes = await sharp({ create: { width: 1280, height: 960, channels: 3, background: '#666666' } }).jpeg().toBuffer();
await getFileStorageRuntime().store.write({ key: fileKey, data: bytes, mode: 'create', integrity: true });
await prisma.palletTrackingFrame.create({ data: {
  id: frameId, cameraId: camera.id, capturedAt, fileKey, byteSize: bytes.length, width: 1280, height: 960,
  status: 'analyzed', analyzedAt: capturedAt, peopleMaskedAt: capturedAt,
} });
const { _max } = await prisma.palletTrackingObject.aggregate({ _max: { seq: true } });
const objects = [];
for (const [i, box] of [[0.08, 0.35, 0.3, 0.7], [0.62, 0.35, 0.84, 0.7]].entries()) { // 左・右。間は大きく空ける
  const seq = (_max.seq ?? 0) + 1 + i;
  const object = await prisma.palletTrackingObject.create({ data: {
    seq, cameraId: camera.id, firstSeenAt: capturedAt, lastSeenAt: capturedAt, lastBox: box, embedding: Buffer.alloc(16, i + 1), confirmed: true,
  } });
  await prisma.palletTrackingDetection.create({ data: { frameId, cameraId: camera.id, capturedAt, objectId: object.id, box, score: 1, load: 0 } });
  objects.push({ id: object.id, label: `P${seq}` });
}
await writeFile('/tmp/prepare/pallet.json', JSON.stringify({ camera: camera.name, objects }));
await prisma.$disconnect();
process.exit(0);
