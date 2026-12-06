import type { FastifyInstance } from 'fastify';
import { apiProcessGroupToPrisma } from '../../services/part-measurement/part-measurement-process-group.adapter.js';

import { listActiveProductionThreeKeyTemplateResourceCds } from '../../services/part-measurement/production-three-key-template-read.js';


import {
  listTemplatesQuerySchema,
  activeTemplateExistsQuerySchema,
  listTemplateCandidatesQuerySchema,
  serializeTemplate,
  type PartMeasurementRouteDeps
} from './shared.js';

const activeResourceCdsQuerySchema = activeTemplateExistsQuerySchema.omit({ resourceCd: true });

export function registerProductionTemplateReadRoutes(app: FastifyInstance, deps: PartMeasurementRouteDeps): void {
  const {
    allowView,
    templateService,
    templateCandidateService
  } = deps;

    app.get('/part-measurement/templates/candidates', { preHandler: allowView }, async (request) => {
      const q = listTemplateCandidatesQuerySchema.parse(request.query);
      const processGroup = apiProcessGroupToPrisma(q.processGroup);
      const rows = await templateCandidateService.listCandidates({
        fhincd: q.fhincd,
        processGroup,
        resourceCd: q.resourceCd,
        fkojun: q.fkojun,
        fhinmei: q.fhinmei,
        q: q.q
      });
      return {
        candidates: rows.map((row) => ({
          matchKind: row.matchKind,
          selectable: row.selectable,
          itemCount: row.itemCount,
          template: serializeTemplate({ ...row.template, items: [] })
        }))
      };
    });

    app.get('/part-measurement/templates/active-exists', { preHandler: allowView }, async (request) => {
      const q = activeTemplateExistsQuerySchema.parse(request.query);
      const processGroup = apiProcessGroupToPrisma(q.processGroup);
      const exists = await templateService.existsActiveProductionThreeKeyTemplate(
        q.fhincd,
        processGroup,
        q.resourceCd,
        q.fkojun
      );
      return { exists };
    });

    app.get('/part-measurement/templates/active-resource-cds', { preHandler: allowView }, async (request) => {
      const q = activeResourceCdsQuerySchema.parse(request.query);
      const processGroup = apiProcessGroupToPrisma(q.processGroup);
      const resourceCds = await listActiveProductionThreeKeyTemplateResourceCds(q.fhincd, processGroup, q.fkojun);
      return { resourceCds };
    });

    app.get('/part-measurement/templates', { preHandler: allowView }, async (request) => {
      const q = listTemplatesQuerySchema.parse(request.query);
      const processGroup =
        q.processGroup === 'grinding' ? 'GRINDING' : q.processGroup === 'cutting' ? 'CUTTING' : undefined;
      const list = await templateService.listTemplates({
        fhincd: q.fhincd,
        processGroup,
        resourceCd: q.resourceCd,
        fkojun: q.fkojun,
        includeInactive: q.includeInactive === true
      });
      return { templates: list.map((t) => serializeTemplate({ ...t, items: t.items })) };
    });
}
