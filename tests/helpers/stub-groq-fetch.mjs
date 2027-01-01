/**
 * Test helper: replaces globalThis.fetch with a Groq stub for
 * parse-attack-data.js runs. Loaded via `node --import <this file> <script>`.
 *
 * Behaviour is driven by env vars:
 *   GROQ_STUB_MODE    — ok (default) | 429-then-ok | 429-always | 429-long | invalid-json
 *   GROQ_STUB_ENTRIES — JSON array of entries served for every HTTP 200
 *                       (mode ok / 429-then-ok; default: empty entries)
 *   GROQ_STUB_404     — comma-separated country list that gets HTTP 404
 *                       (checked before the mode, no retries)
 *   FETCH_LOG         — every request is appended as one JSON line
 *                       { url, status, body } (body = the request payload)
 */
import { appendFileSync } from 'node:fs';

let callCount = 0;

function serveEntries() {
  const entries = process.env.GROQ_STUB_ENTRIES
    ? JSON.parse(process.env.GROQ_STUB_ENTRIES)
    : [];
  return {
    choices: [{ message: { content: JSON.stringify({ entries, skipped: [] }) } }],
  };
}

globalThis.fetch = async (url, opts = {}) => {
  callCount++;
  const u = String(url);
  const body = typeof opts.body === 'string' ? opts.body : '';
  const mode = process.env.GROQ_STUB_MODE || 'ok';
  const countryMatch = body.match(/Country: (\w+)/);
  const country = countryMatch ? countryMatch[1] : '';

  const respond = (payload, status = 200, headers = {}) => {
    if (process.env.FETCH_LOG) {
      appendFileSync(process.env.FETCH_LOG, JSON.stringify({ url: u, status, body }) + '\n');
    }
    return new Response(JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json', ...headers },
    });
  };
  const textRespond = (text, status = 200, headers = {}) => {
    if (process.env.FETCH_LOG) {
      appendFileSync(process.env.FETCH_LOG, JSON.stringify({ url: u, status, body }) + '\n');
    }
    return new Response(text, { status, headers });
  };

  const notFoundCountries = (process.env.GROQ_STUB_404 || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  if (notFoundCountries.includes(country)) {
    return textRespond('{"error":{"message":"model not found"}}', 404);
  }

  switch (mode) {
    case '429-then-ok':
      if (callCount === 1) return textRespond('rate limit', 429, { 'retry-after': '1' });
      return respond(serveEntries());
    case '429-always':
      return textRespond('rate limit', 429, { 'retry-after': '1' });
    case '429-long':
      return textRespond('rate limit', 429, { 'retry-after': '600' });
    case 'invalid-json':
      return textRespond('this is not json');
    default:
      return respond(serveEntries());
  }
};
