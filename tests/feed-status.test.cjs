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

test('lightweight browser polling clears old errors without recreating an unchanged settings backup', async () => {
  let records;
  let backups = 0;
  let calls = 0;
  const bindings = {
    statusRequest: { current: false }, settingsRevision: { current: '' }, currentSettings: { current: [] },
    backupRef: { current: null }, backupSettings: () => { backups++; },
    api: async () => ({ revision: 'v1', settings: calls++ === 0 ? [{ id: 'a', errorMessage: 'old error' }] : undefined,
      statuses: [{ id: 'a', state: 'available', lastUpdated: '2026-12-01T03:00:00Z' }], scheduler: null }),
    setFeeds: value => { records = value; }, setScheduler: () => {}, setServerAvailable: () => {},
    setBackupMode: () => {}, setStatusError: () => {}, setLastRefreshTime: () => {}
  };
  const poll = loadFunction('app/page.tsx', 'loadSyncStatus', bindings);
  await poll();
  await poll();
  assert.equal(records[0].errorMessage, undefined);
  assert.equal(backups, 1);
});
