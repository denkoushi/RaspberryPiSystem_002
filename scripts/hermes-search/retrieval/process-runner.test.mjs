import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { conditionSha256 } from './cause-categories.mjs';
import { readCauseStore } from './cause-store.mjs';
import { runAxes, runCauseBatch } from './cause-runner.mjs';
import { PROCESS_CRITERIA, PROCESS_DEFINITION, PROCESS_STORE_SCHEMA, buildProcessQuestions } from './process-categories.mjs';

const answer = choice => ({ questions }) => ({ answers: Object.fromEntries(Object.keys(questions).map(key => [key, { choice }])) });
async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'process-runner-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { HERMES_RETRIEVAL_CAUSE_ENABLED: 'true', HERMES_RETRIEVAL_CAUSE_STORE: path.join(dir, 'retrieval-cause.jsonl'), HERMES_RETRIEVAL_CAUSE_STATUS: path.join(dir, 'retrieval-cause-status.json') };
  return { dir, env };
}
const shop = (condition, extra = {}) => ({ kind: 'nonconformity', originDepartmentCode: '110507051', condition, remarks: 'remarks-fixture', ...extra });

test('process criteria are fixed and the hash is stable', () => {
  assert.deepEqual(PROCESS_CRITERIA, {
    grinding: '研削: 砥石を使う研削盤での加工で起きた不適合。砥石、ドレス、研削の作業、研削盤のマグネットでの固定などが書かれている。',
    cutting: '切削: 刃物を使うフライス、マシニング、旋盤での加工で起きた不適合。ドリル、タップ、座ぐり、エンドミル、バイト、工具長や工具径、切削抵抗、パレット、加工プログラムなどが書かれている。',
    unknown: '読み取れない: 研削か切削かを示す記述が無い、またはどちらにも当てはまる。',
  });
  assert.equal(buildProcessQuestions(['x']).questions.r1.instructions.includes('no=1'), true);
  assert.equal(conditionSha256('  ＡＢＣ１２３　ドリル\n\n  径が   違う '), '990d1d15d36c6219d02b5f410eed28d996e89a60b2e0224d658bff2aac0c69af');
});

test('process runner sends only machine-shop condition text and keeps the cause store untouched', async t => {
  const { dir, env } = await fixture(t);
  const seen = [];
  const records = [shop('fixture-a'), { kind: 'nonconformity', originDepartmentCode: 'OTHER', condition: 'fixture-b' }];
  const status = await runCauseBatch({ records, env, definition: PROCESS_DEFINITION, evaluate: input => { seen.push(input.state); return answer('grinding')(input); } });
  assert.deepEqual(seen, [{ records: [{ no: 1, condition: 'fixture-a' }] }]);
  assert.equal(status.processed, 1);
  const store = await readCauseStore(path.join(dir, 'retrieval-process.jsonl'), { schema: PROCESS_STORE_SCHEMA, ids: PROCESS_DEFINITION.ids });
  assert.equal(store.get(conditionSha256('fixture-a')).categoryId, 'grinding');
  assert.equal(store.has(conditionSha256('fixture-b')), false);
  assert.equal(JSON.parse(await readFile(path.join(dir, 'retrieval-process-status.json'), 'utf8')).schema, 'hermes-retrieval-process-status/v1');
  await assert.rejects(readFile(env.HERMES_RETRIEVAL_CAUSE_STORE, 'utf8'));
});

test('the process axis runs after a failing cause axis and the reverse', async t => {
  const { dir, env } = await fixture(t);
  t.mock.method(console, 'info', () => {});
  const records = [shop('fixture-a')];
  await runAxes(records, { env, evaluate: input => { if ('check' in input.questions.r1.criteria) throw Error('transport'); return answer('cutting')(input); } });
  const process = await readCauseStore(path.join(dir, 'retrieval-process.jsonl'), { schema: PROCESS_STORE_SCHEMA, ids: PROCESS_DEFINITION.ids });
  assert.equal(process.get(conditionSha256('fixture-a')).categoryId, 'cutting');
  assert.equal((await readCauseStore(env.HERMES_RETRIEVAL_CAUSE_STORE)).size, 0);
  await runAxes(records, { env, evaluate: input => { if ('grinding' in input.questions.r1.criteria) throw Error('transport'); return answer('check')(input); } });
  assert.equal((await readCauseStore(env.HERMES_RETRIEVAL_CAUSE_STORE)).get(conditionSha256('fixture-a')).categoryId, 'check');
  assert.equal((await readCauseStore(path.join(dir, 'retrieval-process.jsonl'), { schema: PROCESS_STORE_SCHEMA, ids: PROCESS_DEFINITION.ids })).size, 1);
});
