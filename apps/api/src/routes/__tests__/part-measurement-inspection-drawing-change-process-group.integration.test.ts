import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { buildServer } from '../../app.js';
import { prisma } from '../../lib/prisma.js';
import { createAuthHeader, createTestUser } from './helpers.js';

process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/borrow_return';
process.env.JWT_ACCESS_SECRET ??= 'test-access-secret-1234567890';
process.env.JWT_REFRESH_SECRET ??= 'test-refresh-secret-1234567890';

const MIN_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function buildMultipartPng(name: string, fileBuffer: Buffer): { body: Buffer; contentType: string } {
  const boundary = `----testPmPg${Date.now()}`;
  const crlf = '\r\n';
  const parts: Buffer[] = [];
  const push = (s: string) => parts.push(Buffer.from(s, 'utf8'));
  push(`--${boundary}${crlf}`);
  push(`Content-Disposition: form-data; name="name"${crlf}${crlf}${name}${crlf}`);
  push(`--${boundary}${crlf}`);
  push(
    `Content-Disposition: form-data; name="file"; filename="drawing.png"${crlf}Content-Type: image/png${crlf}${crlf}`
  );
  parts.push(fileBuffer);
  push(`${crlf}--${boundary}--${crlf}`);
  return {
    body: Buffer.concat(parts),
    contentType: `multipart/form-data; boundary=${boundary}`
  };
}

function validInspectionDrawingItems(label = 'L1') {
  return [
    {
      sortOrder: 0,
      datumSurface: 'A',
      measurementPoint: 'B',
      measurementLabel: label,
      displayMarker: '1',
      markerXRatio: 0.25,
      markerYRatio: 0.75,
      nominalValue: 20,
      lowerLimit: 19.98,
      upperLimit: 20.02
    }
  ];
}

async function cleanPartMeasurementTables() {
  await prisma.partMeasurementInspectionLabelSetting.deleteMany({});
  await prisma.selfInspectionMeasurementValueRevision.deleteMany({});
  await prisma.selfInspectionRegistrationPolicyConfig.deleteMany({});
  await prisma.selfInspectionRecordApproval.deleteMany({});
  await prisma.selfInspectionMeasurementValue.deleteMany({});
  await prisma.selfInspectionLotEntry.deleteMany({});
  await prisma.selfInspectionSessionResetAuditLog.deleteMany({});
  await prisma.selfInspectionSession.deleteMany({});
  await prisma.partMeasurementResult.deleteMany({});
  await prisma.partMeasurementSheet.deleteMany({});
  await prisma.partMeasurementSession.deleteMany({});
  await prisma.partMeasurementTemplate.deleteMany({});
  await prisma.partMeasurementTemplateSiblingGroup.deleteMany({});
  await prisma.partMeasurementVisualTemplate.deleteMany({});
}

describe('inspection drawing template change-process-group API', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  let closeServer: (() => Promise<void>) | null = null;
  let adminToken: string;

  beforeAll(async () => {
    app = await buildServer();
    closeServer = async () => {
      await app.close();
    };
  });

  beforeEach(async () => {
    await cleanPartMeasurementTables();
    const admin = await createTestUser('ADMIN');
    adminToken = admin.token;
  });

  afterAll(async () => {
    if (closeServer) {
      await closeServer();
    }
  });

  async function createVisualTemplateId(): Promise<string> {
    const upload = buildMultipartPng('change-pg', MIN_PNG);
    const up = await app.inject({
      method: 'POST',
      url: '/api/part-measurement/visual-templates',
      headers: { ...createAuthHeader(adminToken), 'content-type': upload.contentType },
      payload: upload.body
    });
    expect(up.statusCode).toBe(200);
    return up.json().visualTemplate.id as string;
  }

  it('changes process group for all versions in the same lineage', async () => {
    const visualTemplateId = await createVisualTemplateId();
    const fhincd = `CPG-${Date.now()}`;
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/part-measurement/templates',
      headers: createAuthHeader(adminToken),
      payload: {
        fhincd,
        processGroup: 'cutting',
        resourceCd: 'RES-CPG',
        name: 'change pg single',
        visualTemplateId,
        items: validInspectionDrawingItems()
      }
    });
    expect(createRes.statusCode).toBe(200);
    const v1 = createRes.json().template;

    const reviseRes = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/templates/${v1.id}/revise`,
      headers: createAuthHeader(adminToken),
      payload: {
        name: 'change pg single v2',
        visualTemplateId,
        items: validInspectionDrawingItems('L2')
      }
    });
    expect(reviseRes.statusCode).toBe(200);
    const v2 = reviseRes.json().template;

    const changeRes = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/inspection-drawing/templates/${v2.id}/change-process-group`,
      headers: createAuthHeader(adminToken),
      payload: { processGroup: 'grinding' }
    });
    expect(changeRes.statusCode).toBe(200);
    expect(changeRes.json().template.processGroup).toBe('grinding');

    const rows = await prisma.partMeasurementTemplate.findMany({
      where: { fhincd, resourceCd: 'RES-CPG' },
      orderBy: { version: 'asc' }
    });
    expect(rows.map((row) => `${row.version}:${row.processGroup}`)).toEqual([
      '1:GRINDING',
      '2:GRINDING'
    ]);
  });

  it('returns 409 when target process group already has the same fhincd and resource', async () => {
    const visualTemplateId = await createVisualTemplateId();
    const fhincd = `CPG-CONFLICT-${Date.now()}`;

    const cuttingRes = await app.inject({
      method: 'POST',
      url: '/api/part-measurement/templates',
      headers: createAuthHeader(adminToken),
      payload: {
        fhincd,
        processGroup: 'cutting',
        resourceCd: 'RES-X',
        name: 'cutting row',
        visualTemplateId,
        items: validInspectionDrawingItems()
      }
    });
    expect(cuttingRes.statusCode).toBe(200);

    const grindingRes = await app.inject({
      method: 'POST',
      url: '/api/part-measurement/templates',
      headers: createAuthHeader(adminToken),
      payload: {
        fhincd,
        processGroup: 'grinding',
        resourceCd: 'RES-X',
        name: 'grinding row',
        visualTemplateId,
        items: validInspectionDrawingItems('L2')
      }
    });
    expect(grindingRes.statusCode).toBe(200);
    const grindingTemplate = grindingRes.json().template;

    const changeRes = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/inspection-drawing/templates/${grindingTemplate.id}/change-process-group`,
      headers: createAuthHeader(adminToken),
      payload: { processGroup: 'cutting' }
    });
    expect(changeRes.statusCode).toBe(409);
    expect(changeRes.json().message).toContain('変更先の工程に同じ品番・資源のテンプレートが既に存在します');
  });

  it('changes process group for all sibling group members and versions', async () => {
    const visualTemplateId = await createVisualTemplateId();
    const fhincd = `CPG-GROUP-${Date.now()}`;
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/part-measurement/inspection-drawing/template-groups',
      headers: createAuthHeader(adminToken),
      payload: {
        fhincd,
        processGroup: 'cutting',
        resourceCds: ['RES-G1', 'RES-G2'],
        name: `group ${fhincd}`,
        visualTemplateId,
        items: validInspectionDrawingItems()
      }
    });
    expect(createRes.statusCode).toBe(200);
    const siblingGroupId = createRes.json().group.id as string;
    const firstTemplateId = createRes.json().templates[0].id as string;

    const reviseRes = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/inspection-drawing/template-groups/${siblingGroupId}/revise`,
      headers: createAuthHeader(adminToken),
      payload: {
        name: `group ${fhincd} v2`,
        visualTemplateId,
        items: validInspectionDrawingItems('L2')
      }
    });
    expect(reviseRes.statusCode).toBe(200);

    const changeRes = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/inspection-drawing/templates/${firstTemplateId}/change-process-group`,
      headers: createAuthHeader(adminToken),
      payload: { processGroup: 'grinding' }
    });
    expect(changeRes.statusCode).toBe(200);

    const templates = await prisma.partMeasurementTemplate.findMany({
      where: { fhincd },
      orderBy: [{ resourceCd: 'asc' }, { version: 'asc' }]
    });
    expect(templates.every((row) => row.processGroup === 'GRINDING')).toBe(true);
    expect(templates).toHaveLength(4);

    const group = await prisma.partMeasurementTemplateSiblingGroup.findUniqueOrThrow({
      where: { id: siblingGroupId }
    });
    expect(group.processGroup).toBe('GRINDING');
  });

  it.each([
    { name: 'leaves a detached sibling whose old version was reactivated on its own', action: 'reactivate', g2: 'CUTTING' },
    { name: 'leaves a sibling whose active version is outside the group', action: 'none', g2: 'CUTTING' },
    { name: 'includes a retired sibling', action: 'retire', g2: 'GRINDING' }
  ])('$name', async ({ action, g2 }) => {
    const visualTemplateId = await createVisualTemplateId();
    const fhincd = `CPG-ACT-${Date.now()}`;
    const content = { name: `group ${fhincd}`, visualTemplateId, items: validInspectionDrawingItems() };
    const created = await postOk('inspection-drawing/template-groups', {
      ...content,
      fhincd,
      processGroup: 'cutting',
      resourceCds: ['RES-G1', 'RES-G2']
    });
    const members = created.templates as Array<{ id: string; resourceCd: string }>;
    const g1Id = members.find((row) => row.resourceCd === 'RES-G1')!.id;
    const g2Id = members.find((row) => row.resourceCd === 'RES-G2')!.id;

    let detachedId = '';
    if (action === 'retire') {
      await postOk(`templates/${g2Id}/retire`);
    } else {
      ({ template: { id: detachedId } } = await postOk(`templates/${g2Id}/revise`, { ...content, detachFromSiblingGroup: true }));
    }
    if (action === 'reactivate') {
      await postOk(`templates/${g2Id}/activate`);
      const before = await prisma.partMeasurementTemplate.findMany({
        where: { fhincd, resourceCd: 'RES-G2' },
        orderBy: { version: 'asc' }
      });
      expect(before.map((row) => [row.version, row.isActive, row.siblingGroupId])).toEqual([
        [1, true, null],
        [2, false, null]
      ]);
    }

    await postOk(`inspection-drawing/templates/${g1Id}/change-process-group`, { processGroup: 'grinding' });

    const rows = await prisma.partMeasurementTemplate.findMany({ where: { fhincd } });
    const groupsOf = (resourceCd: string) =>
      [...new Set(rows.filter((row) => row.resourceCd === resourceCd).map((row) => row.processGroup))];
    expect(groupsOf('RES-G1')).toEqual(['GRINDING']);
    expect(groupsOf('RES-G2')).toEqual([g2]);

    // The group has moved on: an old version of a detached resource comes back as a drawing of its own.
    // With the detached version retired, its latest version still tells that it left.
    if (action === 'none') {
      await postOk(`templates/${detachedId}/retire`);
      const { template } = await postOk(`templates/${g2Id}/activate`);
      expect(template).toMatchObject({ isActive: true, processGroup: 'cutting', siblingGroupId: null });
    }
    // A member of the group stays in it when an older version is reactivated.
    await postOk(`templates/${g1Id}/revise`, content);
    await postOk(`templates/${g1Id}/activate`);
    expect(await prisma.partMeasurementTemplate.findUniqueOrThrow({ where: { id: g1Id } }))
      .toMatchObject({ isActive: true, siblingGroupId: created.group.id });
  });

  async function postOk(url: string, payload?: object) {
    const res = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/${url}`,
      headers: createAuthHeader(adminToken),
      payload
    });
    expect(res.statusCode).toBe(200);
    return res.json();
  }

  it.each([
    { name: 'joins the group when a version older than the group is reactivated', drawing: true },
    { name: 'keeps an old version without a drawing out of the group', drawing: false }
  ])('$name', async ({ drawing }) => {
    const visualTemplateId = await createVisualTemplateId();
    const content = { name: 'pre group', visualTemplateId, items: validInspectionDrawingItems() };
    const fhincd = `PRE-GROUP-${Date.now()}`;
    const { template: v1 } = await postOk('templates', {
      ...content,
      ...(drawing ? {} : {
        visualTemplateId: undefined,
        items: [{ sortOrder: 0, datumSurface: 'A', measurementPoint: 'B', measurementLabel: 'L1' }]
      }),
      fhincd,
      processGroup: 'cutting',
      resourceCd: 'RES-P1'
    });
    const { template: v2 } = await postOk(`templates/${v1.id}/revise`, content);
    const { group } = await postOk(`inspection-drawing/templates/${v2.id}/resources`, { resourceCds: ['RES-P2'] });

    const { template } = await postOk(`templates/${v1.id}/activate`);

    expect(template).toMatchObject({ isActive: true, siblingGroupId: drawing ? group.id : null });
    expect(await prisma.partMeasurementTemplate.count({ where: { siblingGroupId: group.id, isActive: true } }))
      .toBe(drawing ? 2 : 1);
    // No one took the resource out of the group, so its grouped version goes back into it.
    expect((await postOk(`templates/${v2.id}/activate`)).template).toMatchObject({ siblingGroupId: group.id });
  });

  it('keeps the group when it was made from a version that is not the newest', async () => {
    const content = { name: 'old source', visualTemplateId: await createVisualTemplateId(), items: validInspectionDrawingItems() };
    const { template: v1 } = await postOk('templates', {
      ...content, fhincd: `OLD-SOURCE-${Date.now()}`, processGroup: 'cutting', resourceCd: 'RES-O1'
    });
    const { template: v2 } = await postOk(`templates/${v1.id}/revise`, content);
    await postOk(`templates/${v2.id}/revise`, content);
    await postOk(`templates/${v2.id}/activate`);
    const { group } = await postOk(`inspection-drawing/templates/${v2.id}/resources`, { resourceCds: ['RES-O2'] });
    for (const id of [v2.id, v1.id]) {
      await postOk(`templates/${v2.id}/retire`);
      expect((await postOk(`templates/${id}/activate`)).template).toMatchObject({ isActive: true, siblingGroupId: group.id });
    }
  });

  it('keeps a resource added to a group in it when its older standalone drawing is reactivated', async () => {
    const visualTemplateId = await createVisualTemplateId();
    const content = { name: 'added later', visualTemplateId, items: validInspectionDrawingItems() };
    const lineage = { fhincd: `ADD-GROUP-${Date.now()}`, processGroup: 'cutting' };
    const { group } = await postOk('inspection-drawing/template-groups', {
      ...content, ...lineage, resourceCds: ['RES-A1', 'RES-A2']
    });
    const { template: old } = await postOk('templates', { ...content, ...lineage, resourceCd: 'RES-A3' });
    await postOk(`templates/${old.id}/retire`);
    await postOk(`inspection-drawing/template-groups/${group.id}/resources`, { resourceCds: ['RES-A3'] });

    const { template } = await postOk(`templates/${old.id}/activate`);

    expect(template).toMatchObject({ isActive: true, siblingGroupId: group.id });
    expect(await prisma.partMeasurementTemplate.count({ where: { siblingGroupId: group.id, isActive: true } })).toBe(3);
  });

  it('keeps the group of a retired resource through a process group change', async () => {
    const content = { name: 'retired member', visualTemplateId: await createVisualTemplateId(), items: validInspectionDrawingItems() };
    const fhincd = `RETIRED-CPG-${Date.now()}`;
    const { template: v1 } = await postOk('templates', { ...content, fhincd, processGroup: 'cutting', resourceCd: 'RES-R1' });
    const { template: v2 } = await postOk(`templates/${v1.id}/revise`, content);
    await postOk(`templates/${v2.id}/revise`, content);
    await postOk(`templates/${v2.id}/activate`);
    const { group } = await postOk(`inspection-drawing/templates/${v2.id}/resources`, { resourceCds: ['RES-R2'] });
    await postOk(`templates/${v2.id}/retire`);
    const other = await prisma.partMeasurementTemplate.findFirstOrThrow({ where: { fhincd, resourceCd: 'RES-R2' } });

    await postOk(`inspection-drawing/templates/${other.id}/change-process-group`, { processGroup: 'grinding' });

    const rows = await prisma.partMeasurementTemplate.findMany({ where: { fhincd, resourceCd: 'RES-R1' } });
    expect(rows.map((row) => row.processGroup)).toEqual(['GRINDING', 'GRINDING', 'GRINDING']);
    expect((await postOk(`templates/${v2.id}/activate`)).template).toMatchObject({ isActive: true, siblingGroupId: group.id });
  });

  it('keeps an older version standalone after the resource was detached from the group', async () => {
    const content = { name: 'detached', visualTemplateId: await createVisualTemplateId(), items: validInspectionDrawingItems() };
    const { template: v1 } = await postOk('templates', {
      ...content, fhincd: `DETACHED-${Date.now()}`, processGroup: 'cutting', resourceCd: 'RES-D1'
    });
    const { template: v2 } = await postOk(`templates/${v1.id}/revise`, content);
    await postOk(`inspection-drawing/templates/${v2.id}/resources`, { resourceCds: ['RES-D2'] });
    await postOk(`templates/${v2.id}/revise`, { ...content, detachFromSiblingGroup: true });

    expect((await postOk(`templates/${v1.id}/activate`)).template).toMatchObject({ isActive: true, siblingGroupId: null });
  });
});
