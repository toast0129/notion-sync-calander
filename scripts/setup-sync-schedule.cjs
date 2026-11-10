// Run once with QSTASH_TOKEN and CRON_SECRET supplied through the environment.
// Secrets are never printed or saved by this script.
async function main() {
  const token = process.env.QSTASH_TOKEN;
  const secret = process.env.CRON_SECRET;
  const base = process.env.NEXT_PUBLIC_BASE_URL;
  if (!token || !secret || !base) throw new Error('Set QSTASH_TOKEN, CRON_SECRET and NEXT_PUBLIC_BASE_URL first.');
  const target = new URL('/api/sync', base);
  if (target.protocol !== 'https:') throw new Error('The production destination must use HTTPS.');
  const api = new URL(process.env.QSTASH_URL || 'https://qstash.upstash.io');
  if (api.protocol !== 'https:' || !['qstash.upstash.io', 'qstash-eu-central-1.upstash.io', 'qstash-us-east-1.upstash.io'].includes(api.hostname)) {
    throw new Error('Use an official QStash API URL.');
  }
  const response = await fetch(`${api.origin}/v2/schedules/${target.href}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Upstash-Cron': '*/5 * * * *',
      'Upstash-Schedule-Id': 'notion-calendar-background-sync',
      'Upstash-Method': 'POST',
      'Upstash-Forward-Authorization': `Bearer ${secret}`,
      'Upstash-Timeout': '240s',
      'Upstash-Retries': '2',
      'Upstash-Retry-Delay': '30000',
      'Content-Type': 'application/json'
    },
    body: '{}'
  });
  if (!response.ok) throw new Error(`QStash schedule creation failed (HTTP ${response.status}). Check the account's console.`);
  const data = await response.json();
  console.log(`Schedule ready: ${data.scheduleId}. Every five minutes, POST ${target.href}`);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
