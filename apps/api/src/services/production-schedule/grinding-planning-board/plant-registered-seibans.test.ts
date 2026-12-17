import { expect, it } from 'vitest';

import { registeredSeibansForPlant } from './planning-source.js';
import { planningPlantScope } from './shared.js';

it('keeps registered order on each plant, sharing mixed seibans and defaulting missing machine rows to Mishima', () => {
  const order = ['BOTH', 'NONE', 'SENDAI', 'UNKNOWN', 'MISHIMA', 'EXCLUDED'];
  const rows = [
    { fseiban: 'MISHIMA', resourceCd: '021' },
    { fseiban: 'SENDAI', resourceCd: ' s1 ' },
    { fseiban: 'SENDAI', resourceCd: null },
    { fseiban: 'BOTH', resourceCd: 'S1' },
    { fseiban: 'BOTH', resourceCd: '021' },
    { fseiban: 'UNKNOWN', resourceCd: 'OTHER' },
    { fseiban: 'EXCLUDED', resourceCd: 'X' },
    { fseiban: 'UNREGISTERED', resourceCd: 'S1' }
  ];
  const sendai = new Set(['S1', 'X']);
  const policy = { grindingResourceCds: ['021'], cuttingExcludedResourceCds: ['X'] };
  expect(registeredSeibansForPlant(order, rows, planningPlantScope(sendai), policy))
    .toEqual(['BOTH', 'NONE', 'UNKNOWN', 'MISHIMA', 'EXCLUDED']);
  expect(registeredSeibansForPlant(order, rows, planningPlantScope(sendai, 'sendai'), policy))
    .toEqual(['BOTH', 'SENDAI']);
});
