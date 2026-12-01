import { writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { d1Read, d1ReadMany, d1RequireConfig } from '../lib/d1.ts';

// Observe real deliveries; never send extra cron requests or change the schedule.
const cutoff = Date.parse(process.argv[2] ?? new Date().toISOString());
const deadline = Date.now() + 8 * 60000;
let first;
try {
  while (Date.now() < deadline) {
    const health = await d1Read('calendar-sync:scheduler');
    if (Date.parse(health?.lastFinishedAt) > cutoff && Date.parse(health.lastFinishedAt) >= Date.parse(health.lastStartedAt)) {
      if (health.errorMessage) throw new Error('Scheduled sync reported a failure; check the website activity.');
      if (!first || health.lastStartedAt !== first.health.lastStartedAt) {
        const feeds = (await d1RequireConfig('feeds')).filter(feed => !feed.disabled);
        const keys = feeds.flatMap(feed => [`calendar-sync:feed-${feed.id}`, `calendar-sync:meta-${feed.id}`]);
        const values = await d1ReadMany(keys);
        const snapshots = feeds.map((feed, index) => {
          const cache = values[index * 2];
          const meta = values[index * 2 + 1];
          if (!cache?.calendarGzip || !meta?.contentHash || meta.errorMessage || Date.parse(meta.lastSuccessAt) < Date.parse(health.lastStartedAt)) throw new Error('An active calendar did not complete the scheduled check.');
          return { id: feed.id, contentHash: meta.contentHash, lastSuccessAt: meta.lastSuccessAt,
            cacheHash: createHash('sha256').update(JSON.stringify(cache)).digest('hex') };
        });
        if (!first) {
          first = { health, snapshots };
          console.log(JSON.stringify({ firstScheduledRun: health.lastStartedAt, calendars: snapshots.length }));
        } else {
          const intervalSeconds = (Date.parse(health.lastStartedAt) - Date.parse(first.health.lastStartedAt)) / 1000;
          if (intervalSeconds < 240 || intervalSeconds > 360) throw new Error('Delivery interval is outside the expected five-minute window.');
          let unchanged = 0;
          for (const snapshot of snapshots) {
            const old = first.snapshots.find(value => value.id === snapshot.id);
            if (!old || snapshot.lastSuccessAt <= old.lastSuccessAt) throw new Error('Calendar health did not advance.');
            if (snapshot.contentHash === old.contentHash) {
              unchanged++;
              if (snapshot.cacheHash !== old.cacheHash) throw new Error('Unchanged content rewrote its ICS cache.');
            }
          }
          const report = { checkedAt: new Date().toISOString(), firstRun: first.health, secondRun: health,
            intervalSeconds, calendars: snapshots.length, unchangedCachesPreserved: unchanged, snapshots };
          await writeFile(new URL('../data/d1-scheduled-verification.json', import.meta.url), JSON.stringify(report, null, 2));
          console.log(JSON.stringify({ verified: true, intervalSeconds, healthyCalendars: snapshots.length, unchangedCachesPreserved: unchanged }));
          process.exit(0);
        }
      }
    }
    await new Promise(resolve => setTimeout(resolve, 30000));
  }
  throw new Error('Two healthy scheduled runs were not observed before the verification deadline.');
} catch (error) { console.error(error instanceof Error ? error.message : 'Scheduled verification failed.'); process.exitCode = 1; }
