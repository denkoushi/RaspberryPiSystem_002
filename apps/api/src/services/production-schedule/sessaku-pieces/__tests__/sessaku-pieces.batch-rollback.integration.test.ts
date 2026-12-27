import './sessaku-pieces.test-database.js';
import { AUTO_UNIT_SPLIT_MAX_LOTS } from '../auto-unit-split.service.js';
import { it } from 'vitest';
import { describeDatabase, registerSessakuPieceHooks, productionBatchScale } from './sessaku-pieces.fixture.js';

describeDatabase('sessaku pieces persistence and concurrency', () => {
  registerSessakuPieceHooks();
  it.each([
    { failureIndex: 2, failureCode: 'STALE_SESSAKU_PIECES' },
    { failureIndex: 2, failureCode: 'PIECE_QUANTITY_CONFLICT' },
    { failureIndex: 2, failureCode: 'COMPLETED_PIECE' },
    { failureIndex: 0, failureCode: 'STALE_SESSAKU_PIECES' }
  ])('rolls back one lot and its audit while splitting the rest ($failureIndex / $failureCode)', async (options) => {
    await productionBatchScale(AUTO_UNIT_SPLIT_MAX_LOTS, options);
  }, 180000);
});
