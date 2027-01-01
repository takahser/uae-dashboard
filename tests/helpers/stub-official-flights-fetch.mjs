/**
 * Test helper: replaces globalThis.fetch for .github/scripts/log-official-flights.mjs.
 *
 * Loaded via `node --import <this file> <script>`. Behaviour is selected with
 * STUB_OFFICIAL_MODE:
 *   - "doh-timeout-always" — every DOH request throws a network TypeError
 *   - "doh-timeout-once"   — the first DOH request throws, later ones succeed
 *   - "jed-403"            — same as default (kaia.sa always answers 403)
 * Every requested URL is appended to FETCH_LOG when set.
 */
import { appendFileSync } from 'node:fs';

const mode = process.env.STUB_OFFICIAL_MODE || '';
const logFile = process.env.FETCH_LOG;
const today = new Date().toISOString().split('T')[0];
let dohCalls = 0;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

globalThis.fetch = async (url) => {
  const u = String(url);
  if (logFile) appendFileSync(logFile, u + '\n');

  if (u.includes('dubaiairports.ae')) {
    return json({
      Flights: [
        { scheduledoffblockTime: `${today}T10:00:00`, arrivalDepartureFlag: 'D' },
        { scheduledOnblockTime: `${today}T11:00:00`, arrivalDepartureFlag: 'A' },
      ],
      TotalCount: 2,
    });
  }

  if (u.includes('dohahamadairport.com')) {
    dohCalls++;
    if (mode === 'doh-timeout-always' || (mode === 'doh-timeout-once' && dohCalls === 1)) {
      throw new TypeError('fetch failed');
    }
    return json([{ Codeshare: 'Master' }, { Codeshare: null }]);
  }

  if (u.includes('kaia.sa')) {
    // Dead source: answers 403 "You are not subscribed" — never retryable.
    return json({ '@odata.count': 3, value: [] }, 403);
  }

  if (u.includes('zayedinternationalairport')) {
    return json({}, 403);
  }

  return json({}, 404);
};
