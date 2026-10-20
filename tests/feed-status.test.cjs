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

for (const mode of ['manual', 'automatic']) {
  test(`${mode} refresh updates errors immediately and clears them on recovery`, async () => {
    let feeds = [{ id: 'a', name: 'A', state: 'available', lastUpdated: 'previous', refreshRate: 300 },
      { id: 'b', name: 'B', state: 'disabled', disabled: true }];
    let fail = true;
    let callback;
    const bindings = {
      api: async () => { if (fail) throw new Error('New timeout'); return { lastUpdated: 'new', eventCount: 2 }; },
      setFeeds: updater => { feeds = updater(feeds); },
      setRefreshingIds: () => {}, setError: () => {}, setNotice: () => {},
      setLastRefreshTime: () => {}, addSyncLog: () => {},
      autoRefreshTimers: { current: new Map() },
      clearInterval: () => {}, setInterval: fn => { callback = fn; return 1; }
    };
    const run = loadFunction('app/page.tsx', mode === 'manual' ? 'refreshFeed' : 'setupAutoRefresh', bindings);
    if (mode === 'automatic') run(feeds);
    const refresh = mode === 'manual' ? () => run('a', 'A') : () => callback();
    await refresh();
    assert.equal(feeds[0].state, 'error');
    assert.equal(feeds[0].errorMessage, 'New timeout');
    assert.equal(feeds[0].lastUpdated, 'previous');
    fail = false;
    await refresh();
    assert.equal(feeds[0].state, 'available');
    assert.equal(feeds[0].errorMessage, undefined);
    assert.equal(feeds[0].lastUpdated, 'new');
    assert.equal(feeds[1].state, 'disabled');
  });
}
