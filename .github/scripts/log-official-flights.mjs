#!/usr/bin/env node
/**
 * Fetch today's flight data from official airport APIs
 * and log to verification files for accuracy audits.
 *
 * Each airport is handled separately: a failure is logged, the airport's
 * verification file is left unchanged and the run continues with the next
 * airport. The process exits 1 when any airport failed.
 *
 * Environment overrides (used by tests):
 *   VERIFY_DIR                  — output directory for flight-log-*.json
 *   OFFICIAL_FLIGHT_RETRY_DELAYS — comma-separated retry delays in ms
 *                                 (default "2000,5000,10000")
 */

import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const VERIFY_DIR = process.env.VERIFY_DIR || join(__dirname, '../../public/verification');

mkdirSync(VERIFY_DIR, { recursive: true });

function getToday() {
  const d = new Date();
  return d.toISOString().split('T')[0];
}

function getYesterday() {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().split('T')[0];
}

function formatDOH(isoDate) {
  const [y, m, d] = isoDate.split('-');
  return `${d}-${m}-${y}`;
}

function delay(ms) {
  return new Promise(r => setTimeout(r, ms));
}

const FETCH_TIMEOUT = 20_000; // 20 seconds per request, headers + body
const RETRY_DELAYS = (process.env.OFFICIAL_FLIGHT_RETRY_DELAYS || '2000,5000,10000')
  .split(',')
  .map(s => Number(s.trim()))
  .filter(n => Number.isFinite(n) && n >= 0);

/** HTTP status that is worth retrying (rate limit / server error). */
class RetryableHttpError extends Error {
  constructor(status) {
    super(`HTTP ${status}`);
    this.name = 'RetryableHttpError';
    this.status = status;
  }
}

/**
 * Fetch with a hard timeout that also covers reading the body — the abort
 * signal stays armed until the body has been fully consumed.
 */
async function fetchWithTimeout(url, opts = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);
  try {
    const res = await fetch(url, { ...opts, signal: controller.signal });
    const text = await res.text();
    const nullBody = [101, 204, 205, 304].includes(res.status);
    return new Response(nullBody ? null : text, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch with retries: up to RETRY_DELAYS.length retries after the first
 * attempt. Retries network errors, timeouts (AbortError) and HTTP 429/5xx —
 * but not other 4xx, which fail immediately.
 */
async function fetchWithRetry(url, opts = {}) {
  let attempt = 0;
  for (;;) {
    try {
      const res = await fetchWithTimeout(url, opts);
      if (res.status === 429 || res.status >= 500) {
        throw new RetryableHttpError(res.status);
      }
      return res;
    } catch (err) {
      const retryable =
        err instanceof RetryableHttpError ||
        err.name === 'AbortError' || // timeout (or explicit abort)
        err instanceof TypeError;    // network errors surface as TypeError("fetch failed")
      if (!retryable || attempt >= RETRY_DELAYS.length) throw err;
      const wait = RETRY_DELAYS[attempt];
      console.log(`    retrying in ${wait}ms (${err.message})`);
      await delay(wait);
      attempt++;
    }
  }
}

// ─────────────────────────────────────────────────────────────
// DXB: Dubai International
// Fetches from rolling window (includes today)
// ─────────────────────────────────────────────────────────────
async function fetchDXB(dateStr) {
  console.log(`  Fetching DXB for ${dateStr}...`);
  const url = 'https://dubaiairports.ae/docs/passengerslibraries/flights-library/flights-data.json';

  const res = await fetchWithRetry(url, {
    headers: { 'Referer': 'https://dubaiairports.ae/' }
  });

  if (!res.ok) {
    throw new Error(`DXB: HTTP ${res.status}`);
  }

  const data = await res.json();

  // Response structure: { Flights: [...], TotalCount, ... }
  const flights = Array.isArray(data.Flights) ? data.Flights : [];

  // Departures use scheduledoffblockTime, arrivals use scheduledOnblockTime
  const dayFlights = flights.filter(f => {
    const dt = f.scheduledoffblockTime || f.scheduledOnblockTime || '';
    return String(dt).startsWith(dateStr);
  });

  // arrivalDepartureFlag: 'A' = arrival, 'D' = departure
  const departures = dayFlights.filter(f => f.arrivalDepartureFlag === 'D');
  const arrivals = dayFlights.filter(f => f.arrivalDepartureFlag === 'A');

  return {
    date: dateStr,
    departures: departures.length,
    arrivals: arrivals.length,
    total: departures.length + arrivals.length,
    source: 'dubaiairports.ae',
    fetchedAt: new Date().toISOString(),
    raw: { totalInResponse: flights.length, matchedDate: dayFlights.length, totalCount: data.TotalCount }
  };
}

// ─────────────────────────────────────────────────────────────
// DOH: Hamad International (Doha)
// API works with today's date
// ─────────────────────────────────────────────────────────────
async function fetchDOH(dateStr) {
  console.log(`  Fetching DOH for ${dateStr}...`);
  const dohDate = formatDOH(dateStr);
  const baseUrl = 'https://dohahamadairport.com/webservices/fids';

  async function fetchType(type) {
    const url = `${baseUrl}?type=${type}&startTime=${dohDate}%2000:00:00&endTime=${dohDate}%2023:59:59`;
    const res = await fetchWithRetry(url, {
      headers: { 'Referer': 'https://dohahamadairport.com/' }
    });
    if (!res.ok) {
      throw new Error(`DOH ${type}: HTTP ${res.status}`);
    }
    const data = await res.json();
    const flights = Array.isArray(data) ? data
      : Array.isArray(data.flights) ? data.flights
      : Array.isArray(data.data) ? data.data
      : [];

    // Filter: operating flights only (not codeshares)
    return flights.filter(f =>
      f.Codeshare === 'Master' || f.Codeshare === null || f.Codeshare === undefined
    );
  }

  const deps = await fetchType('departures');
  await delay(300);
  const arrs = await fetchType('arrivals');

  return {
    date: dateStr,
    departures: deps.length,
    arrivals: arrs.length,
    total: deps.length + arrs.length,
    source: 'dohahamadairport.com',
    fetchedAt: new Date().toISOString(),
    note: 'Operating flights only (Codeshare=Master or null)'
  };
}

// ─────────────────────────────────────────────────────────────
// JED: King Abdulaziz International (Jeddah)
// Uses EarlyOrDelayedDateTime filter with OData
// ─────────────────────────────────────────────────────────────
async function fetchJED(dateStr) {
  console.log(`  Fetching JED for ${dateStr}...`);
  const baseUrl = 'https://www.kaia.sa/ext-api/flightsearch/flights';

  async function fetchType(type) {
    // Use EarlyOrDelayedDateTime for actual flight dates
    const startTime = `${dateStr}T00:00:00+03:00`;
    const endTime = `${dateStr}T23:59:59+03:00`;
    const filter = `(EarlyOrDelayedDateTime ge ${startTime} and EarlyOrDelayedDateTime le ${endTime} and FlightNature eq '${type}')`;
    // Use $top=0 with $count=true to get server-side count without downloading all records
    const url = `${baseUrl}?$filter=${encodeURIComponent(filter)}&$count=true&$top=0`;

    const res = await fetchWithRetry(url, {
      headers: {
        'Referer': 'https://www.kaia.sa/en/Flights',
        'Accept': 'application/json'
      }
    });

    if (!res.ok) {
      throw new Error(`JED ${type}: HTTP ${res.status}`);
    }
    const data = await res.json();
    return {
      count: data['@odata.count'] ?? data.value?.length ?? 0,
      flights: data.value || []
    };
  }

  const deps = await fetchType('DEPARTURE');
  await delay(300);
  const arrs = await fetchType('ARRIVAL');

  return {
    date: dateStr,
    departures: deps.count,
    arrivals: arrs.count,
    total: deps.count + arrs.count,
    source: 'kaia.sa',
    fetchedAt: new Date().toISOString()
  };
}

// ─────────────────────────────────────────────────────────────
// AUH: Abu Dhabi International (Zayed International Airport)
// day=0 = today, day=-1 = yesterday, etc.
// ─────────────────────────────────────────────────────────────
async function fetchAUH(dateStr) {
  console.log(`  Fetching AUH for ${dateStr}...`);

  const today = getToday();
  const yesterday = getYesterday();

  // Determine day parameter: 0 = today, -1 = yesterday
  let dayParam;
  if (dateStr === today) {
    dayParam = 0;
  } else if (dateStr === yesterday) {
    dayParam = -1;
  } else {
    // For other dates, calculate days difference
    const target = new Date(dateStr);
    const now = new Date();
    const diffMs = now - target;
    dayParam = -Math.floor(diffMs / (1000 * 60 * 60 * 24));
    if (dayParam > 0) dayParam = 0; // Future dates not supported, default to today
  }

  const baseUrl = 'https://www.zayedinternationalairport.ae/api/zayed/flight';

  async function fetchType(type) {
    const url = `${baseUrl}/${type}?day=${dayParam}&PageSize=500`;
    const res = await fetchWithRetry(url, {
      headers: {
        'Referer': 'https://www.zayedinternationalairport.ae/',
        'Accept': 'application/json'
      }
    });

    if (!res.ok) {
      throw new Error(`AUH ${type}: HTTP ${res.status}`);
    }
    const data = await res.json();
    // Response structure: { result: { data: [...], total_count: N } }
    return data.result?.total_count ?? data.result?.data?.length ?? 0;
  }

  const deps = await fetchType('departure');
  await delay(300);
  const arrs = await fetchType('arrival');

  return {
    date: dateStr,
    departures: deps,
    arrivals: arrs,
    total: deps + arrs,
    source: 'zayedinternationalairport.ae',
    fetchedAt: new Date().toISOString(),
    method: 'direct-api',
    apiEndpoint: `https://www.zayedinternationalairport.ae/api/zayed/flight/{departure|arrival}?day=${dayParam}&PageSize=500`
  };
}

// ─────────────────────────────────────────────────────────────
// Persistence helpers
// ─────────────────────────────────────────────────────────────
function loadLog(iata) {
  const file = join(VERIFY_DIR, `flight-log-${iata}.json`);
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { airport: iata, entries: [] };
  }
}

function saveLog(iata, data) {
  const file = join(VERIFY_DIR, `flight-log-${iata}.json`);
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  console.log(`  Saved: ${file}`);
}

// ─────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────
const AIRPORTS = [
  ['DXB', fetchDXB],
  ['DOH', fetchDOH],
  ['JED', fetchJED],
  ['AUH', fetchAUH],
];

async function main() {
  const today = getToday();
  console.log(`Fetching official data for: ${today}\n`);

  const results = {};
  const failed = [];

  for (const [iata, fetcher] of AIRPORTS) {
    console.log(`Fetching ${iata}...`);
    try {
      const data = await fetcher(today);
      if (!data || typeof data.total !== 'number' || data.total <= 0) {
        throw new Error(`empty result (total=${data ? data.total : 'none'})`);
      }
      results[iata] = data;
      const log = loadLog(iata);
      log.entries = log.entries.filter(e => e.date !== today);
      log.entries.push(data);
      log.entries.sort((a, b) => a.date.localeCompare(b.date));
      log.lastUpdated = new Date().toISOString();
      saveLog(iata, log);
      console.log(`  ${iata}: ${data.total} flights (${data.departures} dep, ${data.arrivals} arr)\n`);
    } catch (err) {
      // Log the failure, leave the airport's file unchanged, keep going so
      // one airport's timeout cannot discard the others' results.
      console.error(`  ${iata}: FAILED — ${err.message}\n`);
      failed.push(iata);
    }
    await delay(500);
  }

  console.log('Done.');
  console.log('\nSummary:');
  console.log('--------');
  for (const [iata, data] of Object.entries(results)) {
    console.log(`${iata}: ${data.date} - ${data.total} flights (${data.departures} dep, ${data.arrivals} arr)`);
  }
  if (failed.length > 0) {
    console.error(`Failed airports: ${failed.join(', ')}`);
    process.exit(1);
  }
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
