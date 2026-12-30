// assembly-editor-review の準備。API の箱で標準入力から実行する。
import { createHash, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import sharp from 'sharp';

const only = process.argv.slice(2).filter(a => /^[A-Z]\d+[a-z]?$/.test(a));
const run = id => !only.length || only.includes(id);
const token = randomUUID().slice(0, 8);
const data = {};
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

// 左上から時計回りに赤・緑・黄・青。先頭の数画素だけ変え、過去の工程確定と混ざらないようにする。
async function photo(width, height) {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const color = y < height / 2 ? (x < width / 2 ? 0xff0000 : 0x00ff00) : (x < width / 2 ? 0x0000ff : 0xffff00);
      pixels.writeUIntBE(color, (y * width + x) * 3, 3);
    }
  }
  pixels.write(randomUUID());
  return sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

try {
  let badgePhoto;
  for (const id of ['E1', 'E5'].filter(run)) {
    const { prisma } = await import('/app/apps/api/dist/lib/prisma.js');
    const { getFileStorageRuntime } = await import('/app/apps/api/dist/services/file-storage/file-storage-runtime.js');
    const bytes = await photo(480, 300);
    if (id === 'E5') badgePhoto = bytes;
    const sha256 = hash(bytes);
    const storageKey = 'procedure-materials/' + sha256 + '/original';
    const name = '検証台本' + id + token + '.png';
    await getFileStorageRuntime().store.write({ key: storageKey, data: bytes, mode: 'create', integrity: true });
    await prisma.procedureMaterial.create({ data: {
      origin: 'GMAIL', kind: 'PHOTO', gmailDedupeKey: name, gmailMessageId: name, receivedAt: new Date(),
      originalFileName: name, subjectHint: name, storageKey, sha256, contentType: 'image/png',
      byteSize: bytes.length, width: 480, height: 300,
    } });
    data[id] = { name, storageKey };
  }
  if (run('E3')) await writeFile('/tmp/prepare/E3.png', await photo(400, 600));
  if (run('E3')) { // 同じ写真を1ページいっぱいに置いた PDF
    const { getSharedChromium } = await import('/app/apps/api/dist/services/signage/loan-grid/playwright/playwright-browser-pool.js');
    const page = await (await getSharedChromium()).newPage();
    const src = 'data:image/png;base64,' + (await photo(400, 600)).toString('base64');
    await page.setContent(`<style>*{margin:0}img{display:block;width:400px;height:600px}</style><img src="${src}">`, { waitUntil: 'load' });
    await writeFile('/tmp/prepare/E3.pdf', await page.pdf({ width: '400px', height: '600px', printBackground: true, pageRanges: '1' }));
    await page.close();
  }
  for (const id of ['E4', 'E5'].filter(run)) {
    const { PrismaWorkInstructionRepository } = await import('/app/apps/api/dist/services/work-instructions/repositories/prisma-work-instruction.repository.js');
    const { WorkInstructionFileStoreAdapter } = await import('/app/apps/api/dist/services/work-instructions/work-instruction-file-store.adapter.js');
    const { computeWorkInstructionContentHash } = await import('/app/apps/api/dist/services/work-instructions/domain/update-policy.js');
    const repo = new PrismaWorkInstructionRepository();
    const partNumber = 'KS' + id + token.toUpperCase();
    const images = new Map();
    const assets = [], steps = [];
    for (const step of id === 'E4' ? [1, 2, 3] : [1]) {
      const bytes = id === 'E5' ? badgePhoto : await photo(480, 300);
      const assetId = randomUUID(), imageName = step + '.png', sha256 = hash(bytes);
      images.set(assetId, bytes);
      assets.push({ assetId, imageName, sha256, storageKey: 'work-instruction-assets/' + assetId,
        sizeBytes: bytes.length, mimeType: 'image/png' });
      steps.push({ step, text: '検証工程' + step, imageName, imageHash: sha256 });
    }
    const stagedAssets = await repo.stageAssets({ assets });
    await new WorkInstructionFileStoreAdapter().writeStagedAssets(stagedAssets, images);
    const rawManifest = { partNumber, shootingTarget: '研削', steps };
    const packet = { ...rawManifest, rawManifest, contentHash: computeWorkInstructionContentHash(rawManifest,
      assets.map(({ imageName, sha256 }) => ({ imageName, sha256 }))),
      source: { system: '検証台本', list: partNumber, itemId: 1, modified: new Date() } };
    const result = await repo.applyPacket({ packet, stagedAssets });
    if (result.outcome !== 'APPLIED' || !result.publishedVersionId) throw new Error('作業手順を公開できない');
    data[id] = { ...data[id], partNumber, steps };
  }
  await writeFile('/tmp/prepare/assembly.json', JSON.stringify(data));
} catch (error) {
  throw new Error('流せず: 写真の準備に失敗 ' + error.message);
}
process.exit(0);
