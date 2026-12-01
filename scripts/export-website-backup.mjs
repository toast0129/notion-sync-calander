import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { feedVersion } from '../lib/feed-version.ts';

// Alternative when source Redis credentials are unavailable locally.
// Reads authoritative API settings and old subscription URLs; never invents IDs.
export async function exportWebsiteBackup(origin, request = fetch) {
  const base = new URL(origin).origin;
  async function json(path) {
    const response = await request(`${base}${path}`, { cache: 'no-store', signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`Source API unavailable (HTTP ${response.status}); export stopped.`);
    return response.json();
  }
  const before = await json('/api/feeds?view=status');
  if (!Array.isArray(before.settings) || !before.settings.length || !Array.isArray(before.statuses)) throw new Error('Nonempty original settings and sync status are required.');
  const [mail, activity] = await Promise.all([json('/api/email-to-notion/config'), json('/api/activity')]);
  if (!mail.config || !Array.isArray(mail.config.mappings) || !Array.isArray(activity.logs)) throw new Error('Email settings or logs are missing.');
  const records = { feeds: before.settings, 'email-to-notion-config': mail.config };
  const ids = new Set();
  for (const feed of before.settings) {
    if (!feed.id || ids.has(feed.id) || feed.calendarUrl !== `${base}/api/calendar-feed/${feed.id}.ics`) throw new Error('Source IDs/URLs are invalid; export stopped.');
    ids.add(feed.id);
    if (feed.disabled) continue;
    const state = before.statuses.find(status => status.id === feed.id);
    if (!state) throw new Error('Sync metadata missing; export stopped.');
    const response = await request(feed.calendarUrl, { cache: 'no-store', signal: AbortSignal.timeout(240000) });
    const calendar = await response.text();
    if (!response.ok || !calendar.startsWith('BEGIN:VCALENDAR') || !calendar.trimEnd().endsWith('END:VCALENDAR')) throw new Error('A source subscription is unavailable or incomplete; export stopped.');
    const meta = {
      version: feedVersion(feed), eventCount: (calendar.match(/BEGIN:VEVENT/g) ?? []).length,
      lastSuccessAt: response.headers.get('X-Calendar-Last-Success') || state.lastUpdated,
      lastAttemptAt: state.lastAttemptAt ?? state.lastUpdated,
      nextSyncAt: state.nextSyncAt,
      errorMessage: state.errorMessage
    };
    if (!meta.lastAttemptAt || !meta.nextSyncAt || !meta.lastSuccessAt) throw new Error('Source sync timestamps missing; export stopped.');
    records[`calendar-sync:feed-${feed.id}`] = { ...meta, calendar };
    records[`calendar-sync:meta-${feed.id}`] = meta;
  }
  const [after, latestMail] = await Promise.all([json('/api/feeds?view=status'), json('/api/email-to-notion/config')]);
  if (JSON.stringify(before.settings) !== JSON.stringify(after.settings) || JSON.stringify(mail.config) !== JSON.stringify(latestMail.config)) throw new Error('Settings changed during export; discard and retry.');
  if (after.scheduler) records['calendar-sync:scheduler'] = after.scheduler;
  return { exportedAt: new Date().toISOString(), source: 'production-apis-and-subscriptions', records, logs: activity.logs };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const backup = await exportWebsiteBackup(process.argv[2] ?? 'https://notion-sync-calander.vercel.app');
    await writeFile(new URL('../data/redis-d1-backup.json', import.meta.url), JSON.stringify(backup), { flag: 'wx', mode: 0o600 });
    console.log(`Exported ${backup.records.feeds.length} original calendars with unchanged URLs, available ICS, email settings and recent logs. D1 was not activated.`);
  } catch (error) { console.error(error instanceof Error ? error.message : 'Website export failed.'); process.exitCode = 1; }
}
