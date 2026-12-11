'use strict';

// The API writes relative imports with a `.js` suffix (ESM output), but the source files are `.ts`.
// eslint-plugin-import's node resolver cannot map `./x.js` to `./x.ts`, so such imports stayed
// unresolved and import/no-restricted-paths and import/no-cycle silently skipped them.
// This resolver tries the `.ts` file first and otherwise defers to the node resolver.
const { createRequire } = require('node:module');

const pluginRequire = createRequire(require.resolve('eslint-plugin-import'));
const nodeResolver = pluginRequire('eslint-import-resolver-node');

exports.interfaceVersion = 2;

exports.resolve = function resolve(source, file, config) {
  if (source.startsWith('.') && source.endsWith('.js')) {
    const result = nodeResolver.resolve(source.slice(0, -'.js'.length), file, config);
    if (result.found) {
      return result;
    }
  }
  return nodeResolver.resolve(source, file, config);
};
