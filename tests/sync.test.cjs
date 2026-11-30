const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function moduleFrom(file, imports, bindings = {}) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const context = { exports: {}, Error, Date, Buffer, Response, Request, AbortController, setTimeout, clearTimeout,
    require: name => { if (name in imports) return imports[name]; if (name === './d1') return { useD1: () => false }; return require(name); }, ...bindings };
  vm.runInNewContext(code, context, { filename: file });
  return context.exports;
}

function harness() {
  let time = Date.parse('2026-11-10T02:00:00Z');
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [time])); } static now() { return time; } }
  const env = moduleFrom('lib/env.ts', {}, { process: { env: { NOTION_TOKEN: 'fixture' } } });
  const originalNotion = moduleFrom('lib/notion.ts', { './env': env });
  const feed = { id: 'a', name: 'A', databaseId: 'db', dateProperty: 'Date', titleProperty: 'Title',
    descriptionProperties: [], filters: [], refreshRate: 300, createdAt: 'created', updatedAt: 'updated' };
  const state = { feeds: [feed, { ...feed, id: 'b', name: 'B' }], snapshots: new Map(), logs: [], health: null,
    queries: 0, schemas: 0, locked: false, failure: false, gate: null, snapshotReads: 0, batches: 0 };
  const store = { readFeeds: async () => state.feeds, getFeed: async id => state.feeds.find(feed => feed.id === id) };
  const storage = {
    readSnapshot: async id => { state.snapshotReads++; return state.snapshots.get(id) ?? null; },
    readSnapshotMeta: async id => state.snapshots.get(id) ?? null,
    readSnapshotMetas: async ids => ids.map(id => state.snapshots.get(id) ?? null),
    writeSnapshot: async (id, snapshot) => state.snapshots.set(id, JSON.parse(JSON.stringify(snapshot))),
    writeSyncBatch: async (entries, logs) => {
      if (!entries.length && !logs.length) return;
      state.batches++;
      for (const { id, snapshot } of entries) state.snapshots.set(id, JSON.parse(JSON.stringify(snapshot)));
      state.logs.unshift(...[...logs].reverse());
    },
    appendSyncLog: async log => { state.logs.unshift(log); },
    readSyncLogs: async () => state.logs,
    readSchedulerStatus: async () => state.health,
    writeSchedulerStatus: async health => { state.health = health; },
    acquireSyncLock: async () => {
      if (state.locked) return null;
      state.locked = true;
      return async () => { state.locked = false; };
    }
  };
  const notion = { ...originalNotion,
    getDatabaseProperties: async () => { state.schemas++; return [{ name: 'Date', type: 'date' }, { name: 'Title', type: 'title' }]; },
    queryDatabasePages: async () => {
      state.queries++;
      if (state.gate) await state.gate;
      if (state.failure) throw new Error('Notion temporarily unavailable');
      return [{ id: 'event', url: 'https://notion.so/event', last_edited_time: '2026-11-10T00:00:00Z',
        properties: { Date: { type: 'date', date: { start: '2026-11-10' } }, Title: { type: 'title', title: [{ plain_text: 'Meeting' }] } } }];
    }
  };
  const ics = moduleFrom('lib/ics.ts', {});
  const sync = moduleFrom('lib/sync.ts', { './env': env, './notion': notion, './ics': ics, './store': store, './sync-store': storage }, { Date: Clock });
  const imports = { '@/lib/env': env, '@/lib/notion': notion, '@/lib/store': store, '@/lib/sync': sync, '@/lib/sync-store': storage };
  return { state, sync, storage, advance: ms => { time += ms; }, route: file => moduleFrom(file, imports, { process: { env: { CRON_SECRET: 'test-secret' } } }) };
}

test('scheduled sync shares each database query, persists ICS and skips feeds not due', async () => {
  const { state, sync, advance } = harness();
  await sync.syncFeeds('scheduled');
  assert.equal(state.queries, 1);
  assert.equal(state.schemas, 1);
  assert.equal(state.snapshots.size, 2);
  assert.match(state.snapshots.get('a').calendar, /SUMMARY:Meeting/);
  assert.equal(state.logs.length, 2);
  assert.equal(state.logs[0].source, 'scheduled');
  assert.ok(state.health.lastFinishedAt);
  await sync.syncFeeds('scheduled');
  assert.equal(state.queries, 1);
  advance(5 * 60000);
  await sync.syncFeeds('scheduled');
  assert.equal(state.queries, 2);
  assert.equal(state.snapshotReads, 0, 'successful sync must not download old ICS');
  assert.equal(state.batches, 2, 'all feeds of a database are saved in one batch');
});

test('failure preserves last successful ICS and time; subscription serves it without Notion', async () => {
  const h = harness();
  await h.sync.syncFeeds('scheduled');
  const good = { ...h.state.snapshots.get('a') };
  h.advance(5 * 60000);
  h.state.failure = true;
  await h.sync.syncFeeds('scheduled');
  const failed = h.state.snapshots.get('a');
  assert.equal(failed.calendar, good.calendar);
  assert.equal(failed.lastSuccessAt, good.lastSuccessAt);
  assert.match(failed.errorMessage, /unavailable/);
  const route = h.route('app/api/calendar-feed/[feedId]/route.ts');
  const before = h.state.queries;
  const response = await route.GET(new Request('https://example.com'), { params: Promise.resolve({ feedId: 'a.ics' }) });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), good.calendar);
  assert.equal(response.headers.get('X-Calendar-Stale'), 'true');
  assert.equal(h.state.queries, before);
  h.state.failure = false;
  await h.sync.syncFeeds('manual', 'a');
  assert.equal(h.state.snapshots.get('a').errorMessage, undefined);
});

test('overlapping workers are rejected and lock is released after completion', async () => {
  const h = harness();
  let release;
  h.state.gate = new Promise(resolve => { release = resolve; });
  const first = h.sync.syncFeeds('scheduled');
  await assert.rejects(h.sync.syncFeeds('manual', 'a'), error => error.status === 409);
  release();
  await first;
  assert.equal(h.state.locked, false);
});

test('edited settings invalidate old snapshots and disabled feeds never serve cached content', async () => {
  const h = harness();
  await h.sync.syncFeeds('scheduled');
  h.state.feeds[0] = { ...h.state.feeds[0], filters: [{ property: 'Title', operator: 'equals', value: 'Other' }] };
  assert.equal(await h.sync.matchingSnapshot(h.state.feeds[0]), null);
  h.state.feeds[0].disabled = true;
  const response = await h.route('app/api/calendar-feed/[feedId]/route.ts').GET(new Request('https://example.com'), { params: Promise.resolve({ feedId: 'a.ics' }) });
  assert.equal(response.status, 410);
});

test('configuration changes while querying prevent publishing obsolete results', async () => {
  const h = harness();
  let release;
  h.state.gate = new Promise(resolve => { release = resolve; });
  const work = h.sync.syncFeeds('scheduled');
  while (!h.state.queries) await new Promise(resolve => setImmediate(resolve));
  h.state.feeds = h.state.feeds.map(feed => ({ ...feed, disabled: true }));
  release();
  await work;
  assert.equal(h.state.snapshots.size, 0);
});

test('cron authentication rejects untrusted requests and accepts configured secret', async () => {
  const h = harness();
  const route = h.route('app/api/sync/route.ts');
  assert.equal((await route.POST(new Request('https://example.com', { method: 'POST' }))).status, 401);
  assert.equal(h.state.queries, 0);
  assert.equal((await route.POST(new Request('https://example.com', { method: 'POST', headers: { authorization: 'Bearer test-secret' } }))).status, 200);
});

test('manual route saves a snapshot and status API reports durable logs and freshness', async () => {
  const h = harness();
  const response = await h.route('app/api/feeds/[feedId]/refresh/route.ts').POST(new Request('https://example.com'), { params: Promise.resolve({ feedId: 'a' }) });
  assert.equal(response.status, 200);
  const status = await h.sync.feedWithSyncState(h.state.feeds[0]);
  assert.equal(status.eventCount, 1);
  assert.equal(status.syncDelayed, false);
  assert.ok(status.nextSyncAt);
  h.advance(7 * 60000);
  assert.equal((await h.sync.feedWithSyncState(h.state.feeds[0])).syncDelayed, true);
  const response2 = await h.route('app/api/feeds/route.ts').GET();
  const body = await response2.json();
  assert.equal(body.logs[0].source, 'manual');
  assert.equal(body.feeds[0].syncDelayed, true);
  assert.equal(response2.headers.get('cache-control'), 'no-store');
});

test('cold subscription failure returns 503, never an empty success calendar', async () => {
  const h = harness();
  h.state.failure = true;
  const response = await h.route('app/api/calendar-feed/[feedId]/route.ts').GET(new Request('https://example.com'), { params: Promise.resolve({ feedId: 'a.ics' }) });
  assert.equal(response.status, 503);
  assert.equal(h.state.snapshots.get('a').calendar, undefined);
  assert.match(await response.text(), /unavailable/);
});

test('one invalid feed does not prevent another feed of the same database succeeding', async () => {
  const h = harness();
  h.state.feeds[0].dateProperty = 'Missing';
  const results = await h.sync.syncFeeds('scheduled');
  assert.equal(results.find(result => result.feedId === 'a').ok, false);
  assert.equal(results.find(result => result.feedId === 'b').ok, true);
  assert.equal(h.state.queries, 1);
  assert.equal(h.state.locked, false);
});

test('five-minute next-run calculation stays on clock boundaries', () => {
  const h = harness();
  assert.equal(h.sync.nextSyncTime(Date.parse('2026-11-10T02:04:59Z'), 300), '2026-11-10T02:05:00.000Z');
  assert.equal(h.sync.nextSyncTime(Date.parse('2026-11-10T02:05:00Z'), 300), '2026-11-10T02:10:00.000Z');
});

test('Redis publishes snapshot and lightweight metadata together; old lock owner cannot unlock replacement', async () => {
  const values = new Map();
  const transactions = [];
  class Redis {
    async get(key) { return values.get(key) ?? null; }
    async set(key, value, options) {
      if (options?.nx && values.has(key)) return null;
      if (options?.nx) assert.equal(options.ex, 300);
      values.set(key, value); return 'OK';
    }
    async mget(...keys) { return keys.map(key => values.get(key) ?? null); }
    async mset(items) { transactions.push(Object.entries(items)); Object.entries(items).forEach(([key, value]) => values.set(key, value)); }
    multi() {
      const calls = [];
      const transaction = { set: (key, value) => { calls.push([key, value]); }, exec: async () => {
        transactions.push(calls); calls.forEach(([key, value]) => values.set(key, value));
      } };
      return transaction;
    }
    async eval(_script, [key], [token]) { if (values.get(key) === token) values.delete(key); }
  }
  const storage = moduleFrom('lib/sync-store.ts', { '@upstash/redis': { Redis } }, {
    process: { env: { VERCEL: '1', UPSTASH_REDIS_REST_KV_REST_API_URL: 'fixture', UPSTASH_REDIS_REST_KV_REST_API_TOKEN: 'fixture' } }
  });
  await storage.writeSnapshot('a', { version: 'v', calendar: 'ICS', lastAttemptAt: 'now', nextSyncAt: 'later' });
  assert.equal(transactions[0].length, 2);
  assert.equal(values.get('calendar-sync:feed-a').calendar, undefined);
  assert.ok(values.get('calendar-sync:feed-a').calendarGzip);
  assert.equal((await storage.readSnapshot('a')).calendar, 'ICS');
  assert.equal((await storage.readSnapshotMetas(['a']))[0].calendar, undefined);
  const release1 = await storage.acquireSyncLock();
  assert.equal(await storage.acquireSyncLock(), null);
  values.delete('calendar-sync:lock'); // Simulate expiry after the original worker was terminated.
  const release2 = await storage.acquireSyncLock();
  await release1();
  assert.equal(await storage.acquireSyncLock(), null);
  await release2();
  assert.ok(await storage.acquireSyncLock());
});

test('quota failures become a clear 503 and scheduled delivery suppresses repeated retries', async () => {
  const env = moduleFrom('lib/env.ts', {});
  const failure = new Error('ERR This database has reached current Fixed plan limits. Please upgrade manually');
  const response = env.toErrorResponse(failure);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'STORAGE_QUOTA_EXCEEDED');
  const route = moduleFrom('app/api/sync/route.ts', {
    '@/lib/env': env, '@/lib/sync': { syncFeeds: async () => { throw failure; } }
  }, { process: { env: { CRON_SECRET: 'test' } } });
  const delivery = await route.POST(new Request('https://example.com/api/sync', { method: 'POST', headers: { authorization: 'Bearer test' } }));
  assert.equal(delivery.status, 200);
  assert.equal((await delivery.json()).retrySuppressed, true);
});

test('compressed snapshots preserve legacy calendars and batch writes use constant command count', async () => {
  const values = new Map();
  let commandCount = 0;
  class Redis {
    async get(key) { commandCount++; return values.get(key) ?? null; }
    multi() {
      commandCount++; // MULTI
      const calls = [];
      return {
        mset: items => { commandCount++; calls.push(() => Object.entries(items).forEach(([key, value]) => values.set(key, value))); },
        lpush: (key, ...items) => { commandCount++; calls.push(() => values.set(key, items.reverse().concat(values.get(key) ?? []))); },
        ltrim: (key, start, stop) => { commandCount++; calls.push(() => values.set(key, values.get(key).slice(start, stop + 1))); },
        exec: async () => { commandCount++; calls.forEach(fn => fn()); }
      };
    }
  }
  const storage = moduleFrom('lib/sync-store.ts', { '@upstash/redis': { Redis } }, {
    process: { env: { UPSTASH_REDIS_REST_KV_REST_API_URL: 'fixture', UPSTASH_REDIS_REST_KV_REST_API_TOKEN: 'fixture' } }
  });
  const { buildCalendar } = moduleFrom('lib/ics.ts', {});
  const events = Array.from({ length: 80 }, (_, i) => ({ id: `event-${i}`, title: `Meeting ${i}`, start: '2026-11-30T01:00:00Z',
    description: 'Participants: Toast Zheng, Kai Chao\nStatus: Scheduled\nLocation: Meeting room',
    url: `https://notion.so/event-${i}`, lastEditedTime: '2026-11-30T00:00:00Z', allDay: false }));
  const calendar = buildCalendar({ name: 'Fixture', refreshRate: 300 }, events);
  const entries = Array.from({ length: 11 }, (_, i) => ({ id: `feed-${i}`, snapshot: { version: 'v', calendar, lastAttemptAt: 'now', nextSyncAt: 'later' } }));
  const logs = entries.map(({ id }) => ({ id, feedName: id, time: 'now', source: 'scheduled', status: 'success' }));
  await storage.writeSyncBatch(entries, logs);
  assert.equal(commandCount, 5, 'one MSET plus one batch of logs, including MULTI and EXEC');
  const stored = values.get('calendar-sync:feed-feed-0');
  assert.ok(Buffer.byteLength(JSON.stringify(stored)) < Buffer.byteLength(calendar) * 0.3, 'stored ICS should use less than 30% of original bytes');
  assert.equal((await storage.readSnapshot('feed-0')).calendar, calendar);
  values.set('calendar-sync:feed-legacy', { version: 'old', calendar: 'legacy ICS' });
  assert.equal((await storage.readSnapshot('legacy')).calendar, 'legacy ICS');
  assert.equal(values.get('calendar-sync:logs')[0].feedName, 'feed-10');
});
