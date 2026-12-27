import './sessaku-pieces.test-database.js';
import { AUTO_UNIT_SPLIT_MAX_LOTS } from '../auto-unit-split.service.js';
import { it } from 'vitest';
import { describeDatabase, registerSessakuPieceHooks, productionBatchScale } from './sessaku-pieces.fixture.js';

describeDatabase('sessaku pieces persistence and concurrency', () => {
  registerSessakuPieceHooks();
  it('matches every Override, piece and lot audit after a production-scale batch and sequential splits', async () => {
    await productionBatchScale(AUTO_UNIT_SPLIT_MAX_LOTS);
  }, 180000);
  it('matches sequential ranks when other sites include a candidate only through overrides', async () => {
    await productionBatchScale(2, { differentSiteScopes: true });
  }, 180000);
  it('rolls back a PostgreSQL-aborted lot after the cooperative probe throttle and splits the rest', async () => {
    await productionBatchScale(3, { failureIndex: 1, postgresError: true });
  }, 180000);
  it.skipIf(process.env.SESSAKU_SPLIT_MEASURE !== '1')(
    'measures human rank save latency during a production-scale bulk placement upsert', async () => {
      await productionBatchScale(AUTO_UNIT_SPLIT_MAX_LOTS, { measureHumanSave: true });
    }, 180000);
  it.skipIf(process.env.SESSAKU_SPLIT_MEASURE !== '1').each([1, 2, 3, 5, 8, 10, 15, 20])(
    'measures a single production-scale batch including discovery (N=%i)', async (lots) => {
      // Exercise the same complete call with each cap; allow larger samples to finish before selecting the production cap.
      await productionBatchScale(lots, { measure: true });
    }, 180000);
});
