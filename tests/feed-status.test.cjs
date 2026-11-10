const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

// Run the actual functions with storage/network/React setters replaced at their boundaries.
function loadFunction(file, name, bindings) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  let found;
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node;
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(found, `${name} exists`);
  const code = ts.transpileModule(found.getText(source), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const context = { exports: {}, Error, ...bindings };
  vm.runInNewContext(`${code}\nglobalThis.run = ${name};`, context);
  return context.run;
}

test('stored error is removed after a successful refresh and stays removed after reload', async () => {
  let records = [{ id: 'a', state: 'error', errorMessage: 'Old timeout' }];
  const update = loadFunction('lib/store.ts', 'updateFeedStatus', {
    readFeeds: async () => records,
    writeFeeds: async value => { records = JSON.parse(JSON.stringify(value)); }
  });
  await update('a', { state: 'available', lastUpdated: 'success-time' });
  assert.equal(records[0].state, 'available');
  assert.equal(records[0].errorMessage, undefined);
  await update('a', { state: 'error', errorMessage: 'New timeout' });
  assert.equal(records[0].errorMessage, 'New timeout');
  assert.equal(records[0].lastUpdated, 'success-time');
});
