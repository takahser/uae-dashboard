/**
 * Test helper: replaces globalThis.fetch with a stub for the flight scripts.
 *
 * Loaded via `node --import <this file> <script>`. Every requested URL is
 * appended to the file named in FETCH_LOG.
 *
 * FR24 (api.flightradar24.com) behaviour, controlled by env:
 *   FR24_FAIL_CODES          comma-separated IATA codes → HTTP 403 for every page
 *   FR24_THROW_CODES         comma-separated IATA codes → fetch throws (network error)
 *   FR24_INVALID_JSON_CODES  comma-separated IATA codes → HTTP 200, invalid JSON body
 *   FR24_NO_SECTION_CODES    comma-separated IATA codes → HTTP 200, JSON without schedule section
 *   FR24_COUNTS              "DXB:12:34,AUH:5:6" per-code departures:arrivals (default 6:7)
 *
 * AeroDataBox (aerodatabox.p.rapidapi.com) behaviour, controlled by env:
 *   ADB_STATUS        HTTP status for every window (e.g. 403)
 *   ADB_FAIL_WINDOWS  "AM", "PM" or "AM,PM" — those half-day windows return 403
 *   ADB_COUNTS        "OMDB:4:5" per-ICAO departures:arrivals PER WINDOW (default 2:3)
 *   ADB_EMPTY_CODES   comma-separated ICAO codes → {"departures":[],"arrivals":[]}
 *
 * Anything else → empty body with status 200.
 */
import { appendFileSync } from 'node:fs';

const logFile = process.env.FETCH_LOG;

function codeList(name) {
  return (process.env[name] || '').split(',').map((s) => s.trim()).filter(Boolean);
}

function countsMap(name, defDep, defArr) {
  const map = new Map();
  for (const pair of (process.env[name] || '').split(',')) {
    const m = pair.trim().match(/^([A-Z]+):(\d+):(\d+)$/);
    if (m) map.set(m[1], [Number(m[2]), Number(m[3])]);
  }
  return {
    get: (code) => map.get(code) || [defDep, defArr],
  };
}

const fr24Counts = countsMap('FR24_COUNTS', 6, 7);
const adbCounts = countsMap('ADB_COUNTS', 2, 3);

function fr24Response(code, mode, url) {
  const [dep, arr] = fr24Counts.get(code);
  const n = mode === 'departures' ? dep : arr;
  const body = {
    result: {
      response: {
        airport: {
          pluginData: {
            schedule: {
              [mode]: {
                item: { total: n },
                page: { total: 1 },
                data: Array.from({ length: n }, () => ({})),
              },
            },
          },
        },
      },
    },
  };
  return new Response(JSON.stringify(body), { status: 200 });
}

globalThis.fetch = async (url) => {
  const u = String(url);
  if (logFile) appendFileSync(logFile, u + '\n');

  if (u.includes('flightradar24.com')) {
    const code = u.match(/code=([A-Z]+)/)?.[1] || '';
    const mode = u.includes('mode]=departures') ? 'departures' : 'arrivals';
    if (codeList('FR24_THROW_CODES').includes(code)) {
      throw new Error(`stub: network down for ${code}`);
    }
    if (codeList('FR24_FAIL_CODES').includes(code)) {
      return new Response('forbidden', { status: 403 });
    }
    if (codeList('FR24_INVALID_JSON_CODES').includes(code)) {
      return new Response('<not json', { status: 200 });
    }
    if (codeList('FR24_NO_SECTION_CODES').includes(code)) {
      return new Response(JSON.stringify({ result: { response: { airport: { pluginData: {} } } } }), { status: 200 });
    }
    return fr24Response(code, mode, u);
  }

  if (u.includes('aerodatabox.p.rapidapi.com')) {
    const icao = u.match(/\/icao\/([A-Z]+)\//)?.[1] || '';
    if (process.env.ADB_STATUS) {
      return new Response('forbidden', { status: Number(process.env.ADB_STATUS) });
    }
    const window = u.includes('T00:00') ? 'AM' : 'PM';
    if (codeList('ADB_FAIL_WINDOWS').includes(window)) {
      return new Response('forbidden', { status: 403 });
    }
    if (codeList('ADB_EMPTY_CODES').includes(icao)) {
      return new Response(JSON.stringify({ departures: [], arrivals: [] }), { status: 200 });
    }
    const [dep, arr] = adbCounts.get(icao);
    const body = {
      departures: Array.from({ length: dep }, () => ({})),
      arrivals: Array.from({ length: arr }, () => ({})),
    };
    return new Response(JSON.stringify(body), { status: 200 });
  }

  return new Response('', { status: 200 });
};
