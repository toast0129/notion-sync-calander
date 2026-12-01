const { test } = require('node:test');
const assert = require('node:assert/strict');

const feed = { id: 'original-id', name: 'Existing', databaseId: 'db', dateProperty: 'Date', titleProperty: 'Title',
  refreshRate: 300, filters: [], descriptionProperties: [], calendarUrl: 'https://calendar.example/api/calendar-feed/original-id.ics' };

function source(options = {}) {
  let reads = 0;
  const calendar = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:original@notion-calendar-feed\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
  return async url => {
    if (url.includes('?view=status')) {
      reads++;
      return Response.json({ settings: [{ ...feed, ...(options.changed && reads > 1 ? { name: 'Changed' } : {}) }],
        statuses: [{ id: feed.id, lastUpdated: '2026-12-01T03:00:00Z', lastAttemptAt: '2026-12-01T03:00:00Z', nextSyncAt: '2026-12-01T03:05:00Z' }], scheduler: {} });
    }
    if (url.endsWith('/config')) return Response.json({ config: { enabled: true, databaseId: 'mail', mappings: [{ field: 'subject', property: 'Title' }] } });
    if (url.endsWith('/activity')) return Response.json({ logs: [] });
    return new Response(options.empty ? '' : calendar, { status: options.quota ? 503 : 200, headers: { 'X-Calendar-Last-Success': '2026-12-01T03:00:00Z' } });
  };
}

test('website export preserves original settings, event UIDs and email mapping without Redis credentials', async () => {
  const { exportWebsiteBackup } = await import('../scripts/export-website-backup.mjs');
  const { feedVersion } = await import('../lib/feed-version.ts');
  const backup = await exportWebsiteBackup('https://calendar.example', source());
  assert.deepEqual(backup.records.feeds, [feed]);
  const snapshot = backup.records[`calendar-sync:feed-${feed.id}`];
  assert.equal(snapshot.version, feedVersion(feed));
  assert.equal(snapshot.eventCount, 1);
  assert.match(snapshot.calendar, /UID:original@notion-calendar-feed/);
  assert.equal(backup.records['email-to-notion-config'].databaseId, 'mail');
});

test('website export stops on source quota, incomplete ICS or concurrent settings edits', async () => {
  const { exportWebsiteBackup } = await import('../scripts/export-website-backup.mjs');
  for (const options of [{ quota: true }, { empty: true }, { changed: true }]) {
    await assert.rejects(() => exportWebsiteBackup('https://calendar.example', source(options)), /stopped|changed/i);
  }
});
