import { Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';

import { escapeLikePrefix } from '../../../lib/sql-like.js';
import { normalizeWorkInstructionPartNumber } from '../domain/normalization.js';
import {
  assertPage,
  publishedPublicationInclude,
  toPublishedRowView,
  toWorkInstructionRowView
} from './prisma-work-instruction-read-queries.js';
import type { SetupPhotoQuery, SetupPhotoRow } from './work-instruction-repository.port.js';

export async function readSetupPhotos(db: PrismaClient, input: SetupPhotoQuery) {
  assertPage(input);
  return db.$transaction(tx => readRows(tx, input), { isolationLevel: 'RepeatableRead', timeout: 30000 });
}

export async function readSetupPhotoManifest(db: PrismaClient, knownVersion?: string) {
  return db.$transaction(async tx => {
    // Published versions and revisions are immutable, but source image links can
    // be cleared and assets can leave ACTIVE. Avoid loading JSON or memo text.
    const [{ version }] = await tx.$queryRaw<Array<{ version: string }>>(Prisma.sql`
      WITH stamps AS (
        SELECT concat_ws(':', 'p', p."rowId", p."publishedVersionId", p."publishedRevisionId") AS stamp
        FROM "WorkInstructionSourcePublication" p
        UNION ALL
        SELECT concat_ws(':', 'i', s.id, a.id)
        FROM "WorkInstructionSourcePublication" p
        JOIN "WorkInstructionSourceVersionStep" s ON s."sourceVersionId" = p."publishedVersionId"
        JOIN "WorkInstructionAsset" a ON a.id = s."imageAssetId" AND a.status = 'ACTIVE'
        UNION ALL
        SELECT concat_ws(':', 'o', o.id, a.id)
        FROM "WorkInstructionSourcePublication" p
        JOIN "WorkInstructionEditOverlay" o ON o."revisionId" = p."publishedRevisionId"
        JOIN "WorkInstructionEditAsset" a ON a.id = o."editAssetId" AND a.status = 'ACTIVE'
        UNION ALL
        SELECT concat_ws(':', 'l', r.id, r."contentHash", r."updatedAt", s.id, s."updatedAt", a.id)
        FROM "WorkInstructionRow" r
        LEFT JOIN "WorkInstructionStep" s ON s."rowId" = r.id
        LEFT JOIN "WorkInstructionAsset" a ON a.id = s."assetId" AND a.status = 'ACTIVE'
        WHERE NOT EXISTS (SELECT 1 FROM "WorkInstructionSourcePublication" p WHERE p."rowId" = r.id)
      )
      SELECT md5('setup-v1:' || count(*)::text || ':' || coalesce(string_agg(stamp, ',' ORDER BY stamp), '')) AS version
      FROM stamps
    `);
    if (version === knownVersion) return null;
    const { rows } = await readRows(tx);
    return { version, rows };
  }, { isolationLevel: 'RepeatableRead', timeout: 30000 });
}

// A missing page means the entire ordered snapshot. Keep both reads on the
// caller's transaction so publication changes cannot split a snapshot.
async function readRows(tx: Prisma.TransactionClient, input?: SetupPhotoQuery) {
  const filters = [Prisma.sql`TRUE`];
  if (input?.partNumber) filters.push(Prisma.sql`"partNumber" = ${normalizeWorkInstructionPartNumber(input.partNumber)}`);
  if (input?.target) filters.push(Prisma.sql`target = ${input.target}`);
  if (input?.q) {
    const pattern = `%${escapeLikePrefix(input.q.normalize('NFKC'))}%`;
    filters.push(Prisma.sql`("partNumber" ILIKE ${pattern}
      OR normalize("partsName", NFKC) ILIKE ${pattern}
      OR normalize(machine, NFKC) ILIKE ${pattern})`);
  }
  const matches = await tx.$queryRaw<Array<Omit<SetupPhotoRow, 'photos'>>>(Prisma.sql`
    WITH public_rows AS (
      SELECT p."rowId" AS id, v."partNumber", v."shootingTarget", v."sourceModified", v."rawManifest"
      FROM "WorkInstructionSourcePublication" p
      JOIN "WorkInstructionSourceVersion" v ON v.id = p."publishedVersionId"
      UNION ALL
      SELECT r.id, r."partNumber", r."shootingTarget", r."sourceModified", r."rawManifest"
      FROM "WorkInstructionRow" r
      WHERE NOT EXISTS (SELECT 1 FROM "WorkInstructionSourcePublication" p WHERE p."rowId" = r.id)
    ), source AS (
      SELECT id, "partNumber", "shootingTarget", "sourceModified",
        COALESCE(NULLIF(trim("rawManifest"->>'partsName'), ''), trim("rawManifest"->>'parts_name')) AS "partsName",
        trim("rawManifest"->>'machine') AS machine, trim("rawManifest"->>'process') AS process,
        trim("rawManifest"->>'section') AS section,
        regexp_match(trim("rawManifest"->>'date'), '^([0-9]{4})[-/]([0-9]{1,2})[-/]([0-9]{1,2})') AS ymd
      FROM public_rows
    ), classified AS (
      SELECT *, COALESCE(substring("shootingTarget" FROM '(研削|切削)'),
        CASE section WHEN '機械課1係' THEN '切削' WHEN '機械課2係' THEN '研削' END) AS target
      FROM source
    )
    SELECT id, "partNumber", "partsName", machine, "shootingTarget", target, process, section,
      COALESCE(ymd[1] || '/' || lpad(ymd[2], 2, '0') || '/' || lpad(ymd[3], 2, '0'),
               to_char("sourceModified" + interval '9 hours', 'YYYY/MM/DD')) AS date
    FROM classified WHERE ${Prisma.join(filters, ' AND ')}
    ORDER BY date DESC, "sourceModified" DESC, id DESC
    ${input ? Prisma.sql`LIMIT ${input.limit + 1} OFFSET ${input.offset}` : Prisma.empty}
  `);
  const page = input ? matches.slice(0, input.limit) : matches;
  if (!page.length) return { rows: [], hasMore: false };
  const ids = page.map(row => row.id);
  const publications = await tx.workInstructionSourcePublication.findMany({
    where: { rowId: { in: ids } },
    include: publishedPublicationInclude
  });
  const views = new Map(publications.map(toPublishedRowView).map(row => [row.id, row]));
  const legacyIds = ids.filter(id => !views.has(id));
  if (legacyIds.length) {
    const legacy = await tx.workInstructionRow.findMany({
      where: { id: { in: legacyIds }, publication: { is: null } },
      include: { steps: { orderBy: { step: 'asc' }, include: { asset: true } } }
    });
    for (const row of legacy) views.set(row.id, toWorkInstructionRowView(row));
  }
  const rows = page.map(row => ({
    ...row,
    photos: views.get(row.id)!.steps.flatMap(step => step.imageAssetId ? [{
      assetId: step.imageAssetId,
      memo: step.memoOverride ?? step.text,
      overlays: step.overlays ?? [],
      overlayAssets: step.overlayAssets ?? {}
    }] : [])
  }));
  return { rows, hasMore: matches.length > page.length };
}
