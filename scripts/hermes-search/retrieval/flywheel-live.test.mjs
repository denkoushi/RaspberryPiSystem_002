import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LOSS_STAGES, createLiveScorer, lossStage, relevantIds } from './flywheel-live.mjs';
import { loadNonconformityCatalog } from './catalog.mjs';
import { records } from './fixtures/synthetic-records.mjs';
import { LEARNED_SCHEMA, learnedPath, learnedQueriesById, writeLearned } from './flywheel-learn.mjs';

const kept = { a: 'nonconformity:a1', b: 'nonconformity:b1', grades: { dgx: { a: 3, b: 1 }, jev: { a: 3, b: 2 } } };

test('relevant ids are the anchor, plus the near miss only when both graders confirm it', () => {
  assert.deepEqual(relevantIds({ ...kept, kind: 'filter' }), []);
  assert.deepEqual(relevantIds(kept), ['a1']);
  assert.deepEqual(relevantIds({ ...kept, grades: { dgx: { a: 3, b: 3 }, jev: { a: 3, b: 3 } } }), ['a1', 'b1']);
  assert.deepEqual(relevantIds({ ...kept, grades: { dgx: { a: 3, b: 3 }, jev: { a: 3, b: null } } }), ['a1']);
});

test('the loss stage follows where the anchor was lost', () => {
  const relevant = ['a1'];
  assert.equal(lossStage({ relevant, outcome: 'answer', shown: ['nonconformity:a1'], candidates: ['a1'], judged: 30 }), null);
  assert.equal(lossStage({ relevant, outcome: 'answer', shown: ['x9'], candidates: ['x9', 'a1'], judged: 30 }), 'other_shown');
  assert.equal(lossStage({ relevant, outcome: 'no_result', shown: [], candidates: ['x1', 'a1'], judged: 30 }), 'judge_rejected');
  // The anchor ranked below the judged depth counts as outside the pool.
  assert.equal(lossStage({ relevant, outcome: 'no_result', shown: [], candidates: ['x1', 'a1'], judged: 1 }), 'not_in_pool');
  assert.equal(lossStage({ relevant, outcome: 'no_result', shown: [], candidates: [], judged: 30 }), 'not_in_pool');
  assert.equal(lossStage({ relevant, outcome: 'clarification', shown: [], candidates: [], judged: 30 }), 'status');
  assert.equal(lossStage({ relevant, outcome: 'out_of_scope', shown: [], candidates: [], judged: 30 }), 'status');
  assert.equal(lossStage({ relevant, outcome: 'unavailable', shown: [], candidates: [], judged: 30 }), 'status');
  assert.ok(LOSS_STAGES.includes('judge_rejected'));
});

test('live scoring sends candidate query maps to lexical ranking and loads active queries for the baseline', async () => {
  const catalog = loadNonconformityCatalog();
  const evaluate = async ({ questions }) => ({ answers: Object.fromEntries(Object.keys(questions).map((key) => [key,
    key.startsWith('candidate_') || key === 'content' ? { type: 'noul', noul: 0.95 }
      : { type: 'choice', choice: key === 'scope' ? 'nonconformity' : key === 'sort' ? 'relevance' : key === 'limit' ? 'unspecified' : 'none' },
  ])) });
  const query = '学習専用語';
  const learned = [{ schema: LEARNED_SCHEMA, recordId: 'nonconformity:rec-gamma', query, state: 'candidate', source: 'synthetic', from: 'rec-gamma', night: '2026-10-03', at: '2026-10-03T15:00:00Z' }];
  const snapshot = structuredClone(learned);
  assert.deepEqual(learnedQueriesById(learned, { states: null }), new Map([['rec-gamma', [query]]]));
  const row = { a: 'rec-gamma', question: query };
  const options = { records, catalog, evaluate, env: { HERMES_FLYWHEEL_LEARNED_ENABLED: 'false' } };
  const baseline = await (await createLiveScorer(options))(row);
  assert.notEqual(baseline.candidates[0], 'rec-gamma');
  const candidate = await (await createLiveScorer({ ...options, learned }))(row);
  assert.equal(candidate.candidates.length, 4);
  assert.equal(candidate.candidates[0], 'rec-gamma');
  assert.equal(candidate.outcome, 'answer');
  assert.equal(candidate.reason, null);
  assert.equal(candidate.plan.semanticQuery, query);
  assert.equal(candidate.plan.limit, 5);
  assert.ok(Array.isArray(candidate.plan.filters));
  assert.deepEqual(learned, snapshot);
  const empty = await (await createLiveScorer({ ...options, learned: [] }))(row);
  assert.deepEqual(empty.candidates, baseline.candidates);
  assert.deepEqual(empty.shown, baseline.shown);
  const file = learnedPath(await mkdtemp(path.join(tmpdir(), 'live-learned-')));
  await writeLearned(file, [{ ...learned[0], state: 'active' }, { ...learned[0], recordId: 'rec-beta' }]);
  const active = await (await createLiveScorer({ ...options, env: { HERMES_FLYWHEEL_LEARNED_PATH: file } }))(row);
  assert.deepEqual(active.candidates, candidate.candidates);
});

test('live scoring returns the compact recent plan for a filter-only answer', async () => {
  const catalog = loadNonconformityCatalog();
  const evaluate = async ({ questions }) => ({ answers: Object.fromEntries(Object.keys(questions).map((key) => [key,
    key === 'content' ? { type: 'noul', noul: 0.05 }
      : { type: 'choice', choice: key === 'scope' ? 'nonconformity' : key === 'sort' ? 'recent' : key === 'limit' ? '2'
        : Object.entries(questions[key].criteria ?? {}).find(([, description]) => description === 'North Shop')?.[0] ?? 'none' },
  ])) });
  const corpus = records.map((record) => ({ ...record, originDepartmentName: 'North Shop' }));
  const score = await createLiveScorer({ records: corpus, catalog, evaluate, env: { HERMES_RETRIEVAL_DENSE_PROVIDER: 'off', HERMES_FLYWHEEL_LEARNED_ENABLED: 'false' } });
  const live = await score({ question: 'North Shopの不適合を２件' });
  assert.equal(live.outcome, 'answer');
  assert.equal(live.plan.semanticQuery, '');
  assert.deepEqual(live.plan.sort, { field: 'discoveredOn', direction: 'desc' });
  assert.equal(live.plan.limit, 2);
  assert.equal(live.shown.length, 2);
  assert.equal(live.vectorStatus, 'not_requested');
});

test('live scoring records the executor reason from the unavailable receipt', async () => {
  const evaluate = async ({ questions }) => {
    if (Object.keys(questions).some((key) => key.startsWith('candidate_'))) {
      throw Object.assign(new Error('private request and response bodies'), {
        hermesDiagnostic: { provider: 'typesafe-direct', failureCode: 'upstream_http', httpStatus: 403 },
      });
    }
    return { answers: Object.fromEntries(Object.keys(questions).map((key) => [key,
      key === 'content' ? { type: 'noul', noul: 0.95 }
        : { type: 'choice', choice: key === 'scope' ? 'nonconformity' : key === 'sort' ? 'relevance' : key === 'limit' ? 'unspecified' : 'none' },
    ])) };
  };
  const score = await createLiveScorer({ records, catalog: loadNonconformityCatalog(), evaluate,
    env: { HERMES_RETRIEVAL_DENSE_PROVIDER: 'off', HERMES_FLYWHEEL_LEARNED_ENABLED: 'false' } });
  const live = await score({ a: 'rec-alpha', question: 'surface scratch' });
  assert.equal(live.outcome, 'unavailable');
  assert.equal(live.reason, 'relevance judgment failed: upstream_http 403');
  assert.equal(live.loss, 'status');
});

test('live scoring sanitizes and truncates thrown errors, retaining their diagnostic', async () => {
  const error = Object.assign(new Error(`Bearer private-key\n${'x'.repeat(250)}`), {
    hermesDiagnostic: { provider: 'typesafe-direct', failureCode: 'upstream_http', httpStatus: 429 },
  });
  const score = await createLiveScorer({ records, catalog: loadNonconformityCatalog(), evaluate: async () => { throw error; },
    env: { HERMES_RETRIEVAL_DENSE_PROVIDER: 'off', HERMES_FLYWHEEL_LEARNED_ENABLED: 'false' } });
  const live = await score({ a: 'rec-alpha', question: 'surface scratch' });
  assert.equal(live.outcome, 'failed');
  assert.equal(live.reason, `${('[redacted] ' + 'x'.repeat(250)).slice(0, 200)} (upstream_http 429)`);
  assert.equal(live.loss, 'failed');
  assert.equal(live.reason.includes('private-key'), false);
  assert.equal(live.reason.includes('\n'), false);
});

test('live scoring records the unresolved terms behind an ask-back', async () => {
  const evaluate = async ({ questions }) => ({ answers: Object.fromEntries(Object.keys(questions).map((key) => [key,
    key === 'content' ? { type: 'choice', choice: 'maybe' }
      : { type: 'choice', choice: key === 'scope' ? 'nonconformity' : key === 'sort' ? 'relevance' : key === 'limit' ? 'unspecified' : 'none' },
  ])) });
  const score = await createLiveScorer({ records, catalog: loadNonconformityCatalog(), evaluate,
    env: { HERMES_RETRIEVAL_DENSE_PROVIDER: 'off', HERMES_FLYWHEEL_LEARNED_ENABLED: 'false' } });
  const live = await score({ a: 'rec-alpha', question: 'surface scratch' });
  assert.equal(live.outcome, 'clarification');
  assert.equal(live.loss, 'status');
  assert.deepEqual(live.unresolved, ['content']);
});

test('live scoring loads cause mappings and skips relevance for cause-only requests', async () => {
  const { buildCauseQuestions, conditionSha256 } = await import('./cause-categories.mjs');
  const { CAUSE_STORE_SCHEMA, writeCauseStore } = await import('./cause-store.mjs');
  const dir = await mkdtemp(path.join(tmpdir(), 'live-cause-'));
  const file = path.join(dir, 'cause.jsonl');
  const textSha256 = conditionSha256(records[0].condition);
  await writeCauseStore(file, new Map([[textSha256, {
    schema: CAUSE_STORE_SCHEMA, textSha256, categoryId: 'drawing',
    promptSha256: buildCauseQuestions([]).promptSha256, classifiedAt: '2026-10-19T00:00:00Z',
  }]]));
  let calls = 0;
  const score = await createLiveScorer({ records, catalog: loadNonconformityCatalog(),
    env: { HERMES_RETRIEVAL_DENSE_PROVIDER: 'off', HERMES_FLYWHEEL_LEARNED_ENABLED: 'false', HERMES_RETRIEVAL_CAUSE_STORE: file },
    evaluate: async input => {
      calls += 1;
      assert.ok(input.questions.cause);
      return { answers: {
        scope: { type: 'choice', choice: 'nonconformity' }, cause: { type: 'choice', choice: 'drawing' },
        content: { type: 'noul', noul: true }, limit: { type: 'choice', choice: 'unspecified' },
      } };
    },
  });
  const live = await score({ question: '図面の誤りの不適合' });
  assert.equal(live.outcome, 'answer');
  assert.equal(live.plan.causeCategory, 'drawing');
  assert.equal(live.plan.semanticQuery, '');
  assert.deepEqual(live.shown, [records[0].id]);
  assert.equal(calls, 1);
});

test('live breakdown carries only cause bucket values and counts for checking', async () => {
  const { buildCauseQuestions, conditionSha256 } = await import('./cause-categories.mjs');
  const { CAUSE_STORE_SCHEMA, writeCauseStore } = await import('./cause-store.mjs');
  const { checkFilterAnswer } = await import('./flywheel-filter-check.mjs');
  const catalog = loadNonconformityCatalog();
  const file = path.join(await mkdtemp(path.join(tmpdir(), 'live-breakdown-')), 'cause.jsonl');
  const corpus = records.slice(0, 2);
  const textSha256 = conditionSha256(corpus[0].condition);
  await writeCauseStore(file, new Map([[textSha256, { schema: CAUSE_STORE_SCHEMA, textSha256, categoryId: 'drawing',
    promptSha256: buildCauseQuestions([]).promptSha256, classifiedAt: '2026-10-19T00:00:00Z' }]]));
  let calls = 0;
  const score = await createLiveScorer({ records: corpus, catalog, env: { HERMES_RETRIEVAL_CAUSE_STORE: file,
    HERMES_RETRIEVAL_DENSE_PROVIDER: 'off', HERMES_FLYWHEEL_LEARNED_ENABLED: 'false' }, evaluate: async () => {
    calls += 1;
    return { answers: { intent: { type: 'choice', choice: 'breakdown_cause' }, content: { type: 'noul', noul: true } } };
  } });
  const result = await score({ kind: 'filter', question: '多い要因は?' });
  assert.equal(calls, 1);
  assert.equal(result.plan.breakdown, 'cause');
  assert.deepEqual(result.groups, [{ axis: 'cause', buckets: [{ value: 'drawing', count: 1 }] }]);
  assert.equal(checkFilterAnswer({ ...result, records: corpus, catalog, causeById: new Map([[corpus[0].id, 'drawing']]) }).ok, true);
  assert.equal(JSON.stringify(result).includes(corpus[0].condition), false);
});

test('a row with a previous plan reaches the planner as the session it follows', async () => {
  const catalog = loadNonconformityCatalog();
  const states = [];
  const evaluate = async ({ state, questions }) => {
    states.push(state);
    return { answers: Object.fromEntries(Object.keys(questions).map((key) => [key,
      key === 'content' ? { type: 'noul', noul: 0.05 }
        : { type: 'choice', choice: key === 'scope' ? 'nonconformity' : key === 'sort' ? 'recent' : key === 'limit' ? '2' : 'none' },
    ])) };
  };
  const score = await createLiveScorer({ records, catalog, evaluate, env: { HERMES_RETRIEVAL_DENSE_PROVIDER: 'off', HERMES_FLYWHEEL_LEARNED_ENABLED: 'false' } });
  const previousPlan = { sources: ['nonconformity'], filters: [], semanticQuery: '傷', sort: null, limit: 5 };
  await score({ question: '他に何件ある？', previousPlan, previousShown: ['nonconformity:a1'] });
  // Leftover words keep the question off the fast plan, so it reaches the planner.
  await score({ question: '最近の不適合の原因を２件' });
  assert.deepEqual(states[0].previous_plan, previousPlan);
  assert.equal('previous_plan' in states[1], false);
});

test('count results keep their rewrite and action on nightly rows', async () => {
  assert.equal(lossStage({ relevant: ['c0'], outcome: 'count', shown: [], candidates: ['c0'], judged: 30 }), 'count_answer');
  assert.ok(LOSS_STAGES.includes('count_answer'));
  const inputs = [];
  const score = await createLiveScorer({
    records: [{ kind: 'nonconformity', id: 'c0', condition: '合成の傷', discoveredOn: '2026-10-01' }],
    catalog: loadNonconformityCatalog(), env: { HERMES_RETRIEVAL_DENSE_PROVIDER: 'off', HERMES_FLYWHEEL_LEARNED_ENABLED: 'false' },
    evaluate: async input => {
      inputs.push(input);
      return { answers: { scope: { type: 'choice', choice: 'nonconformity' },
        contentCarry: { type: 'choice', choice: 'same' }, followUpAction: { type: 'choice', choice: 'count', confidence: 0.9 },
        limit: { type: 'choice', choice: 'unspecified' },
        ...Object.fromEntries(Object.keys(input.questions).filter(key => key.startsWith('candidate_')).map(key => [key, { type: 'noul', noul: 0.95 }])),
      } };
    },
  });
  const previousPlan = { sources: ['nonconformity'], filters: [], semanticQuery: '合成の傷', limit: 1, sort: 'relevance' };
  const row = await score({ a: 'c0', question: '何件ある？', previousPlan });
  assert.equal(row.outcome, 'count');
  assert.equal(row.followUpAction, 'count');
  assert.equal(row.rewrite, '「合成の傷」に該当する件数');
  assert.equal(row.loss, 'count_answer');
  assert.deepEqual(row.shown, []);
  assert.equal(inputs.filter(input => input.questions.followUpAction).length, 1);
  assert.equal(row.plan.diagnostics, undefined);
});

test('live scorer passes the selected wording version and records it, defaulting to the adopted version', async () => {
  const { DEFAULT_PLANNER_QUESTION_VERSION, CANDIDATE_PLANNER_QUESTION_VERSION } = await import('./planner-jev.mjs');
  for (const questionVersion of [undefined, CANDIDATE_PLANNER_QUESTION_VERSION]) {
    let carry;
    const score = await createLiveScorer({ records, catalog: loadNonconformityCatalog(),
      env: { HERMES_RETRIEVAL_DENSE_PROVIDER: 'off', HERMES_FLYWHEEL_LEARNED_ENABLED: 'false' },
      plannerOptions: questionVersion ? { questionVersion } : undefined,
      evaluate: async ({ questions }) => {
        carry = questions.contentCarry?.instructions ?? carry;
        return { answers: Object.fromEntries(Object.keys(questions).map((key) => [key,
          key.startsWith('candidate_') || key === 'content' ? { type: 'noul', noul: 0.95 }
            : { type: 'choice', choice: key === 'scope' ? 'nonconformity' : key === 'sort' ? 'relevance' : key === 'limit' ? 'unspecified' : key === 'contentCarry' ? 'same' : 'none' },
        ])) };
      },
    });
    const live = await score({ a: 'rec-alpha', question: '類例ある？', previousPlan: { sources: ['nonconformity'], filters: [], semanticQuery: 'surface scratch', sort: 'relevance', limit: 5 } });
    assert.equal(live.questionVersion, questionVersion ?? DEFAULT_PLANNER_QUESTION_VERSION);
    assert.equal(carry.includes('類例'), (questionVersion ?? DEFAULT_PLANNER_QUESTION_VERSION) === CANDIDATE_PLANNER_QUESTION_VERSION);
  }
});

test('live scorer uses the active question wording from its env and honors an explicit version', async () => {
  const { plannerVersionPath, writePlannerVersion } = await import('./flywheel-planner-version.mjs');
  const { DEFAULT_PLANNER_QUESTION_VERSION } = await import('./planner-jev.mjs');
  const file = plannerVersionPath(await mkdtemp(path.join(tmpdir(), 'live-planner-')));
  const oldVersion = 'planner-questions-2026-10-26b';
  await writePlannerVersion(file, { active: oldVersion, candidate: null, checks: [] });
  for (const explicit of [undefined, DEFAULT_PLANNER_QUESTION_VERSION]) {
    let instructions;
    const score = await createLiveScorer({ records, catalog: loadNonconformityCatalog(),
      env: { HERMES_RETRIEVAL_DENSE_PROVIDER: 'off', HERMES_FLYWHEEL_LEARNED_ENABLED: 'false', HERMES_FLYWHEEL_PLANNER_VERSION_PATH: file },
      plannerOptions: { questionVersion: explicit },
      evaluate: async ({ questions }) => {
        instructions = questions.contentCarry.instructions;
        return { answers: { contentCarry: { type: 'choice', choice: 'same' } } };
      },
    });
    const result = await score({ question: '類例ある？', previousPlan: { sources: ['nonconformity'], filters: [], semanticQuery: 'surface scratch' } });
    assert.equal(result.questionVersion, explicit ?? oldVersion);
    if (explicit) assert.match(instructions, /類例.*新しい現象/u);
    else assert.equal(instructions, '`request` の内容条件（何が起きたか）を、`previous_plan` の内容条件と比べて一つ選ぶ。');
  }
});

test('synthetic count follow-up retains receipt resultCount and the previous filter session', async () => {
  const catalog = loadNonconformityCatalog();
  const score = await createLiveScorer({ records: records.map(record => ({ ...record, originDepartmentName: 'North Shop' })), catalog,
    env: { HERMES_RETRIEVAL_DENSE_PROVIDER: 'off', HERMES_FLYWHEEL_LEARNED_ENABLED: 'false' },
    evaluate: async ({ questions }) => ({ answers: Object.fromEntries(Object.keys(questions).map(key => [key,
      key === 'content' ? { type: 'noul', noul: 0.05 }
        : { type: 'choice', choice: key === 'followUpAction' ? 'count' : key === 'scope' ? 'nonconformity'
          : key === 'sort' ? 'recent' : key === 'limit' ? 'unspecified' : key === 'contentCarry' ? 'same' : 'none' },
    ])) }),
  });
  const previousPlan = { sources: ['nonconformity'], filters: [{ source: 'nonconformity', field: 'originDepartmentName', op: 'eq', values: ['North Shop'] }], semanticQuery: '', sort: { field: 'discoveredOn', direction: 'desc' }, limit: 5 };
  const result = await score({ kind: 'follow_up', question: '何件ある？', previousPlan, previousShown: [records[0].id] });
  assert.equal(result.outcome, 'count');
  assert.equal(result.resultCount, records.length);
  assert.equal(result.followUpAction, 'count');
  assert.deepEqual(result.shown, []);
});
