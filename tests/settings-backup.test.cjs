const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, imports = {}, bindings = {}) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const context = { exports: {}, Error, Date, Buffer, TextEncoder, URL, Request, Response,
    require: name => name in imports ? imports[name] : require(name), ...bindings };
  vm.runInNewContext(code, context, { filename: file });
  return context.exports;
}
const backup = load('lib/settings-backup.ts');
const origin = 'https://calendar.example';
const feed = (id = '11111111-1111-4111-8111-111111111111') => ({
  id, name: 'Toast 行事曆', databaseId: 'notion-database', refreshRate: 300,
  dateProperty: 'Date', titleProperty: 'Name', locationProperty: 'Room', descriptionProperties: ['Participants'],
  filters: [{ property: 'Owner', operator: 'contains', value: 'person-id' }, { property: 'Guests', operator: 'contains', value: 'Toast' }],
  filterMode: 'or', disabled: false, state: 'available', calendarUrl: `${origin}/api/calendar-feed/${id}.ics`,
  createdAt: '2026-10-20T01:00:00.000Z', updatedAt: '2026-10-20T01:00:00.000Z'
});
function storage() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

test('browser backup survives reload and outage, strips credentials/status, and preserves IDs, filters and URLs', () => {
  const cache = storage();
  const snapshot = backup.createSettingsBackup([{ ...feed(), NOTION_TOKEN: 'must-not-export', calendar: 'private event', lastUpdated: 'stale' }], origin);
  backup.saveBrowserBackup(cache, snapshot);
  const reloaded = backup.readBrowserBackup(cache, origin);
  assert.equal(reloaded.feeds[0].id, feed().id);
  assert.equal(reloaded.feeds[0].calendarUrl, feed().calendarUrl);
  assert.equal(reloaded.feeds[0].filters[0].value, 'person-id');
  assert.equal(reloaded.feeds[0].filterMode, 'or');
  assert.doesNotMatch(JSON.stringify(reloaded), /must-not-export|private event|lastUpdated/);
  // Failed requests never invoke saveBrowserBackup, so the last known settings
  // remain available even when all network requests are unavailable.
  assert.equal(backup.readBrowserBackup(cache, origin).savedAt, snapshot.savedAt);
  const same = { ...snapshot, savedAt: '2026-11-30T02:00:00.000Z' };
  assert.equal(backup.saveBrowserBackup(cache, same).savedAt, snapshot.savedAt);
});

test('a successful deletion retains the previous nonempty backup; corrupt or foreign backups cannot load silently', () => {
  const cache = storage();
  backup.saveBrowserBackup(cache, backup.createSettingsBackup([feed()], origin));
  backup.saveBrowserBackup(cache, backup.createSettingsBackup([], origin));
  assert.equal(backup.readBrowserBackup(cache, origin).feeds.length, 0);
  assert.equal(backup.readBrowserBackup(cache, origin, true).feeds.length, 1);
  assert.throws(() => backup.readBrowserBackup(cache, 'https://other.example'), /不同網站/);
  cache.setItem(backup.BACKUP_KEY, '{broken');
  assert.throws(() => backup.readBrowserBackup(cache, origin));
  backup.saveBrowserBackup(cache, backup.createSettingsBackup([feed()], origin));
  assert.equal(backup.readBrowserBackup(cache, origin).feeds.length, 1);
});

test('import rejects malformed filters, duplicate IDs, changed URLs and unsupported versions', () => {
  const good = backup.createSettingsBackup([feed()], origin);
  for (const bad of [
    { ...good, version: 2 }, { ...good, feeds: [feed(), feed()] },
    { ...good, feeds: [{ ...feed(), calendarUrl: 'https://malicious.example/' }] },
    { ...good, feeds: [{ ...feed(), filters: [{ property: 'Owner', operator: 'execute', value: 'x' }] }] },
    { ...good, feeds: [{ ...feed(), disabled: 'false' }] }
  ]) assert.throws(() => backup.parseSettingsBackup(bad));
});

function routeHarness() {
  const state = { feeds: [], writes: 0, schemas: 0, fail: false, race: false };
  const env = load('lib/env.ts', {}, { process: { env: { NEXT_PUBLIC_BASE_URL: origin } } });
  const route = load('app/api/feeds/restore/route.ts', {
    '@/lib/env': env, '@/lib/settings-backup': backup,
    '@/lib/notion': { getDatabaseProperties: async () => { state.schemas++; return []; }, validateFeedSettings: async () => {} },
    '@/lib/store': { readFeeds: async () => { if (state.fail) throw new Error('ERR This database has reached current Fixed plan limits'); return structuredClone(state.feeds); },
      writeFeedsIfUnchanged: async (expected, next) => {
        state.writes++;
        if (state.race) { state.race = false; state.feeds.push({ ...feed(), name: 'Concurrent edit' }); return false; }
        assert.equal(JSON.stringify(expected), JSON.stringify(state.feeds)); state.feeds = next; return true;
      }
    }
  });
  return { state, restore: value => route.POST(new Request(`${origin}/api/feeds/restore`, { method: 'POST', body: JSON.stringify(value) })) };
}

test('restore preserves IDs, is idempotent, shares schema queries and keeps conflicting live settings', async () => {
  const { state, restore } = routeHarness();
  const second = feed('22222222-2222-4222-8222-222222222222');
  const file = backup.createSettingsBackup([feed(), second], origin);
  assert.equal((await (await restore(file)).json()).restored, 2);
  assert.equal(state.schemas, 1);
  assert.equal(state.feeds[0].calendarUrl, feed().calendarUrl);
  assert.equal((await (await restore(file)).json()).skipped, 2);
  assert.equal(state.writes, 1);
  state.feeds[0].name = 'Newer live name';
  const result = await (await restore(file)).json();
  assert.equal(result.conflicts.length, 1);
  assert.equal(state.feeds[0].name, 'Newer live name');
});

test('restore stops on quota failure or foreign origin and retries safely after a concurrent change', async () => {
  const { state, restore } = routeHarness();
  const file = backup.createSettingsBackup([feed()], origin);
  state.fail = true;
  assert.equal((await restore(file)).status, 503);
  assert.equal(state.writes, 0);
  state.fail = false;
  assert.equal((await restore(backup.createSettingsBackup([], 'https://other.example'))).status, 400);
  state.race = true;
  const result = await (await restore(file)).json();
  assert.equal(result.restored, 0);
  assert.equal(result.conflicts.length, 1);
  assert.equal(state.feeds[0].name, 'Concurrent edit');
});
