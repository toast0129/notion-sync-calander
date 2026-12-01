import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const base = new URL(process.argv[2] ?? 'http://localhost:3001').origin;
const exact = process.argv.includes('--exact');
const backup = JSON.parse(await readFile(new URL('../data/redis-d1-backup.json', import.meta.url), 'utf8'));
async function json(path) {
  const r = await fetch(base + path, { cache: 'no-store', signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`API verification failed (HTTP ${r.status}).`);
  return r.json();
}
try {
  const [status, mail] = await Promise.all([json('/api/feeds?view=status'), json('/api/email-to-notion/config')]);
  if (JSON.stringify(status.settings) !== JSON.stringify(backup.records.feeds)) throw new Error('Original settings differ. Cutover verification stopped.');
  if (JSON.stringify(mail.config) !== JSON.stringify(backup.records['email-to-notion-config'])) throw new Error('Email mapping differs.');
  const recheck = await json(`/api/feeds?view=status&revision=${status.revision}`);
  if (recheck.settings !== undefined || recheck.logs !== undefined) throw new Error('Lightweight status still returns unchanged settings/logs.');
  const calendars = [];
  for (const feed of status.settings.filter(feed => !feed.disabled)) {
    const url = base + new URL(feed.calendarUrl).pathname;
    const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
    const calendar = await r.text();
    if (!r.ok || !calendar.startsWith('BEGIN:VCALENDAR')) throw new Error('Old subscription URL did not return ICS.');
    const old = backup.records[`calendar-sync:feed-${feed.id}`].calendar;
    if (exact && calendar !== old) throw new Error('Imported ICS bytes differ from original.');
    const etag = r.headers.get('etag');
    if (!etag) throw new Error('Missing ETag.');
    const cached = await fetch(url, { headers: { 'If-None-Match': etag }, signal: AbortSignal.timeout(30000) });
    if (cached.status !== 304 || (await cached.text()) !== '') throw new Error('Conditional subscription failed.');
    calendars.push({ id: feed.id, status: r.status, conditionalStatus: cached.status, bytes: Buffer.byteLength(calendar),
      events: (calendar.match(/BEGIN:VEVENT/g) ?? []).length, sha256: createHash('sha256').update(calendar).digest('hex') });
  }
  const report = { checkedAt: new Date().toISOString(), target: base, settingsAndEmailUnchanged: true, exactCalendarBytes: exact,
    calendars, scheduler: status.scheduler, healthy: status.statuses.filter(feed => feed.state === 'available' && !feed.syncDelayed).length,
    errors: status.statuses.filter(feed => feed.state === 'error').length };
  const filename = base.includes('localhost') ? 'd1-local-verification.json' : 'd1-production-verification.json';
  await writeFile(new URL(`../data/${filename}`, import.meta.url), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ verified: calendars.length, unchangedSettingsAndEmail: true, exact, etag304: calendars.length,
    healthy: report.healthy, errors: report.errors, scheduler: report.scheduler }));
} catch (error) { console.error(error instanceof Error ? error.message : 'Verification failed.'); process.exitCode = 1; }
