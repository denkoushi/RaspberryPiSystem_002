import { ciWorkerDatabaseUrl } from '../../../../test/ci-worker-database.js';

// Imported first by every sessaku-pieces suite: the URL must be installed before the service singleton imports.
export const url = process.env.TEST_DATABASE_URL ?? ciWorkerDatabaseUrl();
export const hasDedicatedDatabase = Boolean(url) && !['/borrow_return', '/postgres', '/template1'].includes(new URL(url!).pathname);
// setup-env already selects the CI worker DATABASE_URL. An explicit local
// TEST_DATABASE_URL must also be installed before the service singleton imports.
if (hasDedicatedDatabase) process.env.DATABASE_URL = url;
