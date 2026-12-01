const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { DatabaseSync } = require('node:sqlite');

function load(file, imports, bindings) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const context = { exports: {}, Error, Date, Buffer, AbortSignal, process: { env: {} },
    require: name => name in imports ? imports[name] : require(name), ...bindings };
  vm.runInNewContext(code, context, { filename: file });
  return context.exports;
}

function harness() {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync('migrations/d1/0001.sql', 'utf8'));
  const env = { STORAGE_BACKEND: 'd1', CLOUDFLARE_ACCOUNT_ID: 'account', CLOUDFLARE_D1_DATABASE_ID: 'database', CLOUDFLARE_D1_API_TOKEN: 'secret' };
  const requests = [];
  const bindings = { process: { env }, fetch: async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ url, body });
    const batch = body.batch ?? [body];
    db.exec('BEGIN');
    try {
      const result = batch.map(query => ({ success: true, results: db.prepare(query.sql).all(...(query.params ?? [])) }));
      db.exec('COMMIT');
      return Response.json({ success: true, result });
    } catch {
      db.exec('ROLLBACK');
      return Response.json({ success: false }, { status: 400 });
    }
  } };
  const d1 = load('lib/d1.ts', {}, bindings);
  const store = load('lib/store.ts', { './d1': d1, './env': { getBaseUrl: () => 'https://calendar.example' } }, bindings);
  const sync = load('lib/sync-store.ts', { './d1': d1 }, bindings);
  return { db, env, d1, store, sync, requests };
}
const backup = () => ({ records: {
  feeds: [{ id: 'old-id', name: 'Existing', databaseId: 'notion-db', calendarUrl: 'https://calendar.example/api/calendar-feed/old-id.ics' }],
  'email-to-notion-config': { enabled: true, databaseId: 'mail-db', mappings: [{ field: 'subject', property: 'Title' }] }
}, logs: [] });

test('D1 migration preserves subscription IDs, email mappings and rejects empty or repeated imports', async () => {
  const { d1, store, db } = harness();
  await assert.rejects(store.readFeeds, /migration is not complete/);
  await assert.rejects(() => store.writeFeeds([]), /migration is not complete/);
  await assert.rejects(() => d1.importD1Backup({ records: { feeds: [] }, logs: [] }), /complete, nonempty/);
  await d1.importD1Backup(backup());
  assert.equal((await store.readFeeds())[0].id, 'old-id');
  assert.equal((await store.readEmailToNotionConfig()).databaseId, 'mail-db');
  const expected = await store.readFeeds();
  const changed = [{ ...expected[0], name: 'New setting' }];
  assert.equal(await store.writeFeedsIfUnchanged(expected, changed), true);
  assert.equal(await store.writeFeedsIfUnchanged(expected, []), false);
  assert.equal((await store.readFeeds())[0].name, 'New setting');
  await assert.rejects(() => d1.importD1Backup(backup()), /refusing to overwrite/);
  db.close();
});

test('D1 persists compressed calendar and metadata atomically, retains newest logs, and enforces lock ownership', async () => {
  const { sync, db, d1 } = harness();
  await assert.rejects(sync.acquireSyncLock, /migration is not complete/);
  await d1.importD1Backup(backup());
  const snapshot = { version: 'v1', calendar: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR', lastAttemptAt: 'now', nextSyncAt: 'later' };
  await sync.writeSyncBatch([{ id: 'old-id', snapshot }], Array.from({ length: 120 }, (_, i) => ({ id: String(i) })));
  assert.equal((await sync.readSnapshot('old-id')).calendar, snapshot.calendar);
  assert.equal((await sync.readSnapshotMetas(['missing', 'old-id']))[1].version, 'v1');
  assert.equal((await sync.readSnapshotMetas(['old-id']))[0].calendar, undefined);
  assert.equal((await sync.readSyncLogs())[0].id, '119');
  assert.equal(db.prepare('SELECT count(*) AS n FROM sync_logs').get().n, 100);
  const release = await sync.acquireSyncLock();
  assert.ok(release);
  assert.equal(await sync.acquireSyncLock(), null);
  db.exec('UPDATE sync_locks SET expires_at = 0');
  const releaseNew = await sync.acquireSyncLock();
  assert.ok(releaseNew);
  await release();
  assert.equal(await sync.acquireSyncLock(), null);
  await releaseNew();
  assert.ok(await sync.acquireSyncLock());
  db.close();
});

test('D1 rejects partial provider failures, rolls back batches, and never falls back on incomplete credentials', async () => {
  const { d1, db, env, store } = harness();
  await assert.rejects(() => d1.d1Query([d1.d1Put('test', 'value'), { sql: 'INSERT INTO missing_table VALUES (1)' }]), /D1 storage request failed/);
  assert.equal(await d1.d1Read('test'), null);
  delete env.CLOUDFLARE_D1_API_TOKEN;
  await assert.rejects(store.readFeeds, /connection is incomplete/);
  env.STORAGE_BACKEND = 'typo';
  await assert.rejects(store.readFeeds, /Unsupported STORAGE_BACKEND/);
  db.close();
});

test('D1 metadata-only checks and failures leave compressed ICS untouched and expose latest status on subscription reads', async () => {
  const { d1, sync, db } = harness();
  await d1.importD1Backup(backup());
  const snapshot = { version: 'v1', calendar: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR', contentHash: 'hash',
    lastSuccessAt: 'first', lastAttemptAt: 'first', nextSyncAt: 'next' };
  await sync.writeSnapshot('old-id', snapshot);
  const readRaw = () => db.prepare('SELECT value FROM app_kv WHERE key = ?').get('calendar-sync:feed-old-id').value;
  const before = readRaw();
  const { calendar, ...meta } = snapshot;
  await sync.writeSyncBatch([{ id: 'old-id', updateCalendar: false, snapshot: { ...meta, lastSuccessAt: 'second', lastAttemptAt: 'second' } }], []);
  assert.equal(readRaw(), before);
  assert.equal((await sync.readSnapshot('old-id')).calendar, calendar);
  assert.equal((await sync.readSnapshot('old-id')).lastSuccessAt, 'second');
  await sync.writeSyncBatch([{ id: 'old-id', updateCalendar: false, snapshot: { ...meta, errorMessage: 'Notion unavailable' } }], []);
  assert.equal(readRaw(), before);
  assert.equal((await sync.readSnapshot('old-id')).errorMessage, 'Notion unavailable');
  db.close();
});

test('D1 quota errors are sanitized and distinguished from transient provider errors', async () => {
  const env = { CLOUDFLARE_ACCOUNT_ID: 'account', CLOUDFLARE_D1_DATABASE_ID: 'db', CLOUDFLARE_D1_API_TOKEN: 'secret' };
  const d1 = load('lib/d1.ts', {}, { process: { env }, fetch: async () => Response.json({ success: false,
    errors: [{ message: 'Your account has exceeded the daily free rows written limit. private SQL here' }]
  }, { status: 400 }) });
  await assert.rejects(() => d1.d1Query([{ sql: 'SELECT 1' }]), error => /D1 quota exceeded/.test(error.message) && !/private SQL/.test(error.message));
  const rows = load('lib/d1.ts', {}, { process: { env }, fetch: async () => Response.json({ success: false,
    errors: [{ message: "Your account has exceeded D1's maximum amount of rows read per day." }]
  }, { status: 400 }) });
  await assert.rejects(() => rows.d1Query([{ sql: 'SELECT 1' }]), /D1 quota exceeded/);
});
