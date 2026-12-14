import test from 'node:test';
import assert from 'node:assert/strict';
import { loadCatalog } from './catalog.mjs';
import { fastPlan } from './fast-plan.mjs';
import { QUERY_PLAN_SCHEMA } from './query-plan.mjs';
import { buildValueIndex } from './value-index.mjs';

const catalog = loadCatalog(['nonconformity', 'knowledge_procedure']);
const records = [
  { originDepartmentName: '東工場製造部機械課', machineName: 'MX-11', partNumber: 'AB-15', nonconformityNo: '7943' },
  { originDepartmentName: '東工場製造部組立課', partNumber: 'AB-16' },
  { originDepartmentName: '西工場製造部機械課', partNumber: 'AB-17' },
  { sourceId: 'knowledge_procedure', title: '溶接工程', partNumber: 'AB-15' }
];
const index = buildValueIndex(records, catalog);
const plan = question => fastPlan(question, catalog, index, '2026-01-10');

test('uses the authorized field names, canonical values, inclusive period and requested count', () => {
  const result = plan('先月の東工場製造部機械課の品番 ＡＢ－１５ の不適合を３件見せて。');
  assert.equal(result.schema, QUERY_PLAN_SCHEMA);
  assert.deepEqual(result.sources, ['nonconformity']);
  assert.deepEqual(result.sort, { field: 'discoveredOn', direction: 'desc' });
  assert.equal(result.limit, 3);
  assert.equal(result.diagnostics.limitExplicit, true);
  assert.equal(result.semanticQuery, '');
  assert.deepEqual(result.filters, [
    { source: 'nonconformity', field: 'discoveredOn', op: 'between', values: ['2025-12-01', '2025-12-31'] },
    { source: 'nonconformity', field: 'partNumber', op: 'eq', values: ['AB-15'] },
    { source: 'nonconformity', field: 'originDepartmentName', op: 'eq', values: ['東工場製造部機械課'] }
  ]);
});

test('uses a whole hierarchy only for a known prefix and keeps a longer name specific', () => {
  const [group] = plan('東工場の最近の不適合3件').filters;
  assert.equal(group.op, 'in');
  assert.deepEqual(new Set(group.values), new Set(records.slice(0, 2).map(r => r.originDepartmentName)));
  assert.deepEqual(plan('東工場製造部組立課の不適合').filters[0].values, ['東工場製造部組立課']);
  assert.equal(plan('機械課の不適合'), null);
});

test('uses catalog labels even when the source label is part of the identifier label', () => {
  assert.deepEqual(plan('不適合番号7943').filters, [
    { source: 'nonconformity', field: 'nonconformityNo', op: 'eq', values: ['7943'] }
  ]);
  const procedure = plan('品番AB-15の手順書を見せて');
  assert.deepEqual(procedure.sources, ['knowledge_procedure']);
  assert.equal(procedure.sort.field, 'publishedOn');
  assert.equal(procedure.limit, 5);
  assert.deepEqual(procedure.filters[0].values, ['AB-15']);
});

test('maps open periods to exclusive executor bounds and preserves an explicit search phrase', () => {
  assert.deepEqual(plan('2024年以降の不適合').filters[0], {
    source: 'nonconformity', field: 'discoveredOn', op: 'after', values: ['2023-12-31']
  });
  assert.deepEqual(plan('2024年以前の不適合').filters[0], {
    source: 'nonconformity', field: 'discoveredOn', op: 'before', values: ['2025-01-01']
  });
  assert.equal(plan('「寸法差」の不適合').semanticQuery, '寸法差');
  assert.equal(plan('最近の不適合3件').limit, 3);
});

test('does not absorb unknown text, another condition, ambiguous time or another source', () => {
  for (const question of [
    '先月の不適合の原因', '先月の不適合の傷', '先月の不適合はない', '先月の不適合A', '先月の不適合は何件',
    '先月の不適合を三件', '先月の不適合を1件と2件', '先月と今月の不適合', '12月の不適合',
    '先月の不適合と手順書', '先月の品番AB-150の不適合', 'AB-15とAB-16の不適合',
    '「割れ」の不適合で未確認', '「割れ」「欠け」の不適合', '先月の記録', '先月の機械課の不適合'
  ]) assert.equal(plan(question), null, question);
});

test('rejects limits that fail query-plan validation without clamping', () => {
  for (const count of [0, 21, 100]) assert.equal(plan(`先月の不適合を${count}件`), null);
});

test('a source hint stands in only when the question names no source', () => {
  const hinted = (question, hint) => fastPlan(question, catalog, index, '2026-01-10', hint);
  assert.equal(plan('東工場製造部機械課の最近3件'), null);
  assert.deepEqual(hinted('東工場製造部機械課の最近3件', 'nonconformity').sources, ['nonconformity']);
  assert.deepEqual(hinted('手順書 溶接工程', 'nonconformity')?.sources ?? null, plan('手順書 溶接工程')?.sources ?? null);
  assert.equal(hinted('東工場製造部機械課の最近3件', 'unknown_source'), null);
  assert.equal(hinted('東工場製造部機械課の原因', 'nonconformity'), null);
});

test('a confirmed department consumes only its spoken term and still requires an indexed value', () => {
  const value = '東工場製造部機械課';
  for (const term of ['機械化', '機械課', value]) {
    const result = fastPlan(term + 'の最近の3件', catalog, index, undefined, 'nonconformity', { term, value });
    assert.deepEqual(result.filters, [{ source: 'nonconformity', field: 'originDepartmentName', op: 'eq', values: [value] }]);
    assert.equal(result.limit, 3);
  }
  assert.equal(fastPlan('機械課の不適合', catalog, index, undefined, null, { term: '機械課', value: '別の工場' }), null);
  assert.equal(fastPlan('機械課の傷の不適合', catalog, index, undefined, null, { term: '機械課', value }), null);
});
