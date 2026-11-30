// Node 22.18+ supports importing this erasable TypeScript module directly.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Redis } from '@upstash/redis';
import { d1Query, importD1Backup } from '../lib/d1.ts';

const file = new URL('../data/redis-d1-backup.json', import.meta.url);
const command = process.argv[2];
try {
  if (command === 'schema') {
    const sql = await readFile(new URL('../migrations/d1/0001.sql', import.meta.url), 'utf8');
    await d1Query(sql.split(';').map(sql => sql.trim()).filter(Boolean).map(sql => ({ sql })));
    console.log('D1 schema ready. No configuration was changed.');
  } else if (command === 'export') {
    const url = process.env.UPSTASH_REDIS_REST_KV_REST_API_URL;
    const token = process.env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN;
    if (!url || !token) throw new Error('Source Redis connection is missing.');
    const redis = new Redis({ url, token });
    const owner = randomUUID();
    if (!await redis.set('calendar-sync:lock', owner, { nx: true, ex: 300 })) throw new Error('Sync is running; retry after completion.');
    try {
      const [feeds, email] = await redis.mget('feeds', 'email-to-notion-config');
      if (!Array.isArray(feeds) || !feeds.length) throw new Error('Source feed settings are missing; no backup was written.');
      const keys = feeds.flatMap(feed => [`calendar-sync:feed-${feed.id}`, `calendar-sync:meta-${feed.id}`]).concat('calendar-sync:scheduler');
      const values = await redis.mget(...keys);
      const logs = await redis.lrange('calendar-sync:logs', 0, 99);
      const records = { feeds, 'email-to-notion-config': email ?? { enabled: false, databaseId: '', mappings: [] } };
      keys.forEach((key, i) => { if (values[i] !== null) records[key] = values[i]; });
      const latest = await redis.mget('feeds', 'email-to-notion-config');
      if (JSON.stringify(latest) !== JSON.stringify([feeds, email])) throw new Error('Settings changed during export; retry.');
      await mkdir(new URL('../data/', import.meta.url), { recursive: true });
      // Never replace an existing backup accidentally; backups stay gitignored.
      await writeFile(file, JSON.stringify({ exportedAt: new Date().toISOString(), records, logs }), { flag: 'wx', mode: 0o600 });
      console.log(`Exported ${feeds.length} calendars, email settings, snapshots and logs to data/redis-d1-backup.json.`);
    } finally {
      await redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", ['calendar-sync:lock'], [owner]);
    }
  } else if (command === 'import') {
    const backup = JSON.parse(await readFile(file, 'utf8'));
    const count = await importD1Backup(backup);
    console.log(`Verified ${count} calendars with unchanged IDs and subscription URLs. D1 is ready for cutover.`);
  } else {
    throw new Error('Usage: node --env-file=.env.local scripts/d1-migrate.mjs schema|export|import');
  }
} catch (error) {
  // Redis errors contain command arguments; do not echo them or credentials.
  console.error(command === 'export' ? 'Redis export failed. Check source availability, quota and backup file; D1 was not activated.' : error instanceof Error ? error.message : 'Migration failed.');
  process.exitCode = 1;
}
