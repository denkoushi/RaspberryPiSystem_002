import path from 'node:path';
import { buildClassificationQuestions, parseClassificationAnswers } from './cause-categories.mjs';
import { causeStatusPathFromEnv, causeStorePathFromEnv } from './cause-store.mjs';

export const PROCESS_CATEGORY_IDS = Object.freeze(['grinding', 'cutting', 'unknown']);
export const PROCESS_PROMPT_VERSION = 'hermes-retrieval-process-prompt/v1';
export const PROCESS_STORE_SCHEMA = 'hermes-retrieval-process/v1';
export const MACHINE_SHOP_DEPARTMENT_CODE = '110507051';
const instructionsTemplate = '`records` の no={no} の「condition」(不適合内容の記述) から、その不適合が起きた加工が研削か切削かを一つ選ぶ。書かれている内容から判断できないときは unknown。';
const criteria = Object.freeze({
  grinding: '研削: 砥石を使う研削盤での加工で起きた不適合。砥石、ドレス、研削の作業、研削盤のマグネットでの固定などが書かれている。',
  cutting: '切削: 刃物を使うフライス、マシニング、旋盤での加工で起きた不適合。ドリル、タップ、座ぐり、エンドミル、バイト、工具長や工具径、切削抵抗、パレット、加工プログラムなどが書かれている。',
  unknown: '読み取れない: 研削か切削かを示す記述が無い、またはどちらにも当てはまる。',
});
const definition = { version: PROCESS_PROMPT_VERSION, instructionsTemplate, criteria };

export const buildProcessQuestions = texts => buildClassificationQuestions(texts, definition);
export const parseProcessAnswers = (answers, count) => parseClassificationAnswers(answers, count, PROCESS_CATEGORY_IDS);

// Same directory as the cause files; no new env keys.
export const PROCESS_DEFINITION = Object.freeze({
  name: 'process',
  ids: PROCESS_CATEGORY_IDS,
  storeSchema: PROCESS_STORE_SCHEMA,
  statusSchema: 'hermes-retrieval-process-status/v1',
  buildQuestions: buildProcessQuestions,
  parseAnswers: parseProcessAnswers,
  accepts: record => record.originDepartmentCode === MACHINE_SHOP_DEPARTMENT_CODE,
  storePath: env => path.join(path.dirname(causeStorePathFromEnv(env)), 'retrieval-process.jsonl'),
  statusPath: env => path.join(path.dirname(causeStatusPathFromEnv(env)), 'retrieval-process-status.json'),
});
export { criteria as PROCESS_CRITERIA };
