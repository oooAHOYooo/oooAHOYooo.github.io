#!/usr/bin/env node

const {
  POSTHOG_PERSONAL_API_KEY,
  POSTHOG_PROJECT_ID,
  RESEND_API_KEY,
  RESEND_FROM_EMAIL,
} = process.env;

const recipient = 'alex@ahoy.ooo';
const hourMs = 60 * 60 * 1000;
const end = new Date(Math.floor(Date.now() / hourMs) * hourMs);
const start = new Date(end.getTime() - hourMs);

async function queryTraffic() {
  const since = start.toISOString().slice(0, 19).replace('T', ' ');
  const until = end.toISOString().slice(0, 19).replace('T', ' ');
  const where = `event = '$pageview' AND properties.$host IN ('ahoy.ooo', 'www.ahoy.ooo')
    AND timestamp >= toDateTime('${since}', 'UTC') AND timestamp < toDateTime('${until}', 'UTC')`;
  const endpoint = `https://us.posthog.com/api/projects/${encodeURIComponent(POSTHOG_PROJECT_ID)}/query/`;
  async function query(sql) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${POSTHOG_PERSONAL_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query: { kind: 'HogQLQuery', query: sql } }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!response.ok) throw new Error(`PostHog query failed (HTTP ${response.status})`);
    const { results } = await response.json();
    if (!Array.isArray(results)) throw new Error('PostHog did not return query results');
    return results;
  }

  const [totals, pages] = await Promise.all([
    query(`SELECT count(), uniq(distinct_id) FROM events WHERE ${where}`),
    query(`SELECT properties.$pathname AS path, count() AS views FROM events WHERE ${where}
      GROUP BY path ORDER BY views DESC LIMIT 5`),
  ]);
  const [[views, visitors]] = totals;
  return { views, visitors, pages };
}

async function main() {
  const missing = Object.entries({
    POSTHOG_PERSONAL_API_KEY, POSTHOG_PROJECT_ID, RESEND_API_KEY, RESEND_FROM_EMAIL,
  }).filter(([, value]) => !value).map(([name]) => name);
  if (missing.length) throw new Error(`Missing workflow settings: ${missing.join(', ')}`);

  const { views, visitors, pages } = await queryTraffic();
  console.log(`PostHog query succeeded for ${start.toISOString()} to ${end.toISOString()}`);
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
  const window = format.formatRange(start, end);
  const topPages = pages.map(([path, count]) =>
    `  ${String(path || '/').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 240)} — ${count}`);
  const body = [
    `AHOY hourly website traffic · ${window}`, '',
    `Pageviews: ${views}`, `Unique visitors: ${visitors}`, '',
    ...(topPages.length ? ['Top pages', ...topPages] : ['No pages recorded in this window.']),
    '', 'Source: PostHog · ahoy.ooo',
  ].join('\n');

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': `ahoy-website-hourly-${start.toISOString().slice(0, 13)}`,
    },
    body: JSON.stringify({
      from: RESEND_FROM_EMAIL,
      to: [recipient],
      subject: `AHOY hourly traffic · ${window}`,
      text: body,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Resend rejected the report (HTTP ${response.status})`);
  const { id } = await response.json();
  console.log(`Resend accepted the hourly report: ${id}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
