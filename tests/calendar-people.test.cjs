const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function loadModule(file, bindings = {}) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const context = { exports: {}, Error, AbortController, setTimeout, clearTimeout, ...bindings };
  vm.runInNewContext(code, context);
  return context.exports;
}

const people = [
  { id: 'toast-user-id', name: 'Toast Zheng', person: { email: 'toast@example.com' } },
  { id: 'kai-user-id', name: 'Kai Chao' }
];
const page = {
  id: 'event-id', url: 'https://notion.so/event-id', last_edited_time: '2026-10-20T00:00:00Z',
  properties: {
    Title: { type: 'title', title: [{ plain_text: 'Meeting' }] },
    Date: { type: 'date', date: { start: '2026-10-20' } },
    People: { type: 'people', people }
  }
};
const feed = {
  name: 'Test calendar', databaseId: 'db', dateProperty: 'Date', titleProperty: 'Title',
  descriptionProperties: ['People'], locationProperty: 'People', refreshRate: 300, filters: []
};
const notion = loadModule('lib/notion.ts', {
  require: () => ({ requireNotionToken: () => 'test', AppError: Error }),
  fetch: async () => ({ ok: true, json: async () => ({ results: [page], has_more: false }) })
});
const { buildCalendar } = loadModule('lib/ics.ts');

test('calendar descriptions and locations show names without user IDs or duplicate email', async () => {
  const events = await notion.getFeedEvents(feed);
  assert.equal(events[0].description, 'People: Toast Zheng, Kai Chao\n\nNotion: https://notion.so/event-id');
  assert.equal(events[0].location, 'Toast Zheng, Kai Chao');
  const ics = buildCalendar(feed, events).replace(/\r\n /g, '');
  assert.ok(ics.includes('DESCRIPTION:People: Toast Zheng\\, Kai Chao'));
  assert.ok(!ics.includes('toast-user-id'));
  assert.ok(!ics.includes('kai-user-id'));
  assert.ok(!ics.includes('toast@example.com'));
});

test('people filtering still matches user IDs, emails and names', async () => {
  for (const value of ['toast-user-id', 'toast@example.com', 'Toast Zheng']) {
    const events = await notion.getFeedEvents({ ...feed, filters: [{ property: 'People', operator: 'equals', value }] });
    assert.equal(events.length, 1, value);
  }
});

test('unnamed people use email or a readable placeholder, never the user ID', async () => {
  const original = page.properties.People.people;
  try {
    page.properties.People.people = [
      { id: 'hidden-1', name: ' ', person: { email: 'someone@example.com' } },
      { id: 'hidden-2' }
    ];
    const events = await notion.getFeedEvents(feed);
    assert.equal(events[0].location, 'someone@example.com, 未命名使用者');
  } finally {
    page.properties.People.people = original;
  }
});
