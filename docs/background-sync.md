# Background calendar sync

The server runs the sync; keeping the website open is unnecessary. QStash sends
an authenticated POST to `/api/sync` at `*/5 * * * *` (288 scheduled calls/day,
plus retries). It checks due feeds, groups by Notion database, fetches each
database's schema and pages once, then applies each feed's filters separately.
The website polls saved status every 15 seconds and never starts a timer-based
Notion sync. Manual Sync is still available.

## Production setup

1. Keep the existing Notion and Redis environment variables. Do not replace or
   migrate the existing Redis database just to enable QStash.
2. Generate a random `CRON_SECRET` (at least 32 random bytes). Add it as a secret
   to this project's Vercel Production environment, then deploy the new code.
3. In QStash create one schedule targeting
   `https://notion-sync-calander.vercel.app/api/sync`, method POST, body `{}`,
   cron `*/5 * * * *`, timeout 240 seconds, two retries, delay 30 seconds.
   Set destination header `Authorization: Bearer <CRON_SECRET>`.
   The secret must match Vercel. Do not place secrets in URLs.
4. Alternatively run `node scripts/setup-sync-schedule.cjs` with `QSTASH_TOKEN`,
   `CRON_SECRET`, `NEXT_PUBLIC_BASE_URL` and optionally the account's `QSTASH_URL`
   in the process environment. The stable schedule ID prevents duplicate jobs.
   QSTASH_TOKEN is only needed for setup, not by the running website.
5. Verify an unauthorized POST returns 401 and a scheduled POST returns 200.
   Verify two successive automatic runs in QStash and the website's Activity,
   while all website tabs are closed between the runs.

The dispatcher runs every five minutes; supported feed intervals are 5, 15, 30
and 60 minutes. Completion can be later than the trigger while Notion responds.
A healthy cache does not force another query until the feed is due. A failed
feed retries on the next delivery, including QStash retries. Read-only Notion
requests retry transient failures at most twice and respect short Retry-After
headers. Write operations are not retried automatically.

## Storage and safety

Existing `feeds` remain the source of configuration. Each feed gets its own
`calendar-sync:feed-<id>` snapshot, and small `meta-<id>` status record; Redis
transactions publish them together. This avoids concurrent read/modify/write
updates of the entire configuration list when recording sync results. A global
Redis lock with ownership-checked release prevents overlapping manual and
scheduled workers. The lease outlives the function's 240-second limit.

Snapshots include a configuration fingerprint. Changed filters, database,
disabled state or field mappings invalidate old results; stale content from old
settings is never served. An unsuccessful refresh preserves the previous good
ICS for the same settings, with its original success timestamp. Failed feeds
and missing scheduler heartbeats are visible on the website. Activity retains
the latest 100 records in Redis and returns the latest 30.

Normal subscription GET requests serve saved ICS without querying Notion or
pretending that serving old data is a new sync. They bootstrap an uncached new
or edited feed, return 503 when no successful snapshot exists, and never return
an empty 200 calendar on failure. HTTP cache must revalidate; calendar apps may
still choose their own polling interval. `X-Calendar-Last-Success` and
`X-Calendar-Stale` report the saved data's freshness.

Local development uses atomic JSON replacement in `data/` and a process-local
lock. Production requires Redis. Do not share a local data directory across
multiple dev-server processes.

## Rollback

Pause the QStash schedule first, then redeploy the previous Vercel deployment.
The old `feeds` configuration is intact; new cache keys may remain unused.
