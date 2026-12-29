/**
 * Test helper: replaces globalThis.fetch with a stub.
 *
 * Loaded via `node --import <this file> <script>`. Every requested URL is
 * appended to the file named in FETCH_LOG. The response body is chosen by
 * substring match on the URL so that scripts/fetch-bonds.js can parse it:
 *   - stlouisfed → one FRED observation
 *   - ecb.europa → ECB CSV with header
 *   - eodhd      → empty JSON array
 *   - anything else → empty body (200)
 */
import { appendFileSync } from 'node:fs';

const logFile = process.env.FETCH_LOG;

globalThis.fetch = async (url) => {
  const u = String(url);
  if (logFile) appendFileSync(logFile, u + '\n');

  let body = '';
  if (u.includes('stlouisfed')) {
    body = '{"observations":[{"date":"2025-01-02","value":"4.5"}]}';
  } else if (u.includes('ecb.europa')) {
    body = 'TIME_PERIOD,OBS_VALUE\n2025-01-02,2.4\n';
  } else if (u.includes('eodhd')) {
    body = '[]';
  }

  return new Response(body, { status: 200 });
};
