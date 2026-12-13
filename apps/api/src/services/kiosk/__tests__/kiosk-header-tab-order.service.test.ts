import { describe, expect, it } from 'vitest';

import { normalizeKioskHeaderTabOrder } from '@raspi-system/shared-types';

describe('kiosk-header-tab-order normalization', () => {
  it('drops unknown ids and appends missing defaults', () => {
    expect(normalizeKioskHeaderTabOrder(['leader_order_board', 'unknown', 'borrow'])).toEqual([
      'leader_order_board',
      'borrow',
      'inventory_settings',
      'self_inspection',
      'instruments_borrow',
      'rigging_borrow',
      'tag_desk',
      'production_schedule',
      'manual_order',
      'grinding_planning_board',
      'progress_overview',
      'load_balancing',
      'purchase_order_lookup',
      'pallet_visualization',
      'pallet_tracking',
      'shelf_master',
      'documents',
      'assembly',
      'part_measurement',
      'inspection_drawing',
      'rigging_analytics',
      'machine_signal',
      'due_management',
      'call'
    ]);
  });

  it('deduplicates ids keeping first occurrence', () => {
    expect(
      normalizeKioskHeaderTabOrder(['borrow', 'self_inspection', 'borrow', 'self_inspection'])
    ).toEqual([
      'borrow',
      'self_inspection',
      'inventory_settings',
      'instruments_borrow',
      'rigging_borrow',
      'tag_desk',
      'production_schedule',
      'manual_order',
      'leader_order_board',
      'grinding_planning_board',
      'progress_overview',
      'load_balancing',
      'purchase_order_lookup',
      'pallet_visualization',
      'pallet_tracking',
      'shelf_master',
      'documents',
      'assembly',
      'part_measurement',
      'inspection_drawing',
      'rigging_analytics',
      'machine_signal',
      'due_management',
      'call'
    ]);
  });
});
