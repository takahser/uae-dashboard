/**
 * Tests for src/lib/flightCapacity.js and the AirportCard component in
 * src/views/FlightsView.jsx.
 *
 * getCapacity is unit-tested with a fixed `now`. AirportCard is rendered with
 * renderToStaticMarkup after loading the view through a Vite server in
 * middleware mode (no browser, no network).
 */
import { test, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { getCapacity, formatFlightDate, isYesterday } from '../src/lib/flightCapacity.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');

const NOW = new Date('2026-12-30T12:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (n) => new Date(NOW.getTime() - n * DAY_MS).toISOString().slice(0, 10);

test('getCapacity: ignores today, unlabelled, provisional and non-numeric rows; picks latest by date', () => {
  const data = {
    preConflictAvg: 211,
    daily: [
      // newest first on purpose — array order must not matter
      { date: daysAgo(1), total: 220, source: 'muscatairport.co.om', departures: null, arrivals: null },
      { date: daysAgo(2), total: 205, source: 'aerodatabox' },
      { date: daysAgo(1), total: 999, source: 'fr24-schedule', provisional: true },
      { date: daysAgo(1), total: 999 }, // unlabelled (OpenSky merge shape)
      { date: daysAgo(1), total: 999, source: 'fr24-schedule' }, // will be provisional next
      { date: NOW.toISOString().slice(0, 10), total: 500, source: 'muscatairport.co.om' }, // today
      { date: daysAgo(1), total: 'oops', source: 'aerodatabox' }, // non-numeric
    ],
  };
  data.daily[4].provisional = true;

  const cap = getCapacity(data, NOW);
  assert.deepStrictEqual(cap, {
    stale: false,
    pct: Math.round(220 / 211 * 100),
    total: 220,
    date: daysAgo(1),
    baseline: 211,
  });
  assert.strictEqual(cap.pct, 104);
});

test('getCapacity: 2-day-old newest usable row is fresh, 3-day-old is stale', () => {
  const fresh = getCapacity({ preConflictAvg: 211, daily: [{ date: daysAgo(2), total: 200, source: 'aerodatabox' }] }, NOW);
  assert.deepStrictEqual(fresh, { stale: false, pct: 95, total: 200, date: daysAgo(2), baseline: 211 });

  const stale = getCapacity({ preConflictAvg: 211, daily: [{ date: daysAgo(3), total: 200, source: 'aerodatabox' }] }, NOW);
  assert.deepStrictEqual(stale, { stale: true, lastDate: daysAgo(3) });
});

test('getCapacity: null when no usable row or no preConflictAvg', () => {
  assert.strictEqual(getCapacity({ preConflictAvg: 211, daily: [{ date: daysAgo(1), total: 100 }] }, NOW), null);
  assert.strictEqual(getCapacity({ preConflictAvg: 211, daily: [] }, NOW), null);
  assert.strictEqual(getCapacity({ daily: [{ date: daysAgo(1), total: 100, source: 'aerodatabox' }] }, NOW), null);
  assert.strictEqual(getCapacity(null, NOW), null);
});

test('date helpers', () => {
  assert.strictEqual(formatFlightDate('2026-04-12'), '12 Apr 2026');
  assert.strictEqual(isYesterday(daysAgo(1), NOW), true);
  assert.strictEqual(isYesterday(daysAgo(2), NOW), false);
});

// ---------------------------------------------------------------------------
// AirportCard rendering
// ---------------------------------------------------------------------------

let vite;
let AirportCard;

before(async () => {
  vite = await createServer({
    root: repoRoot,
    logLevel: 'silent',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: 'custom',
  });
  const mod = await vite.ssrLoadModule('/src/views/FlightsView.jsx');
  AirportCard = mod.AirportCard;
  assert.ok(AirportCard, 'FlightsView must export AirportCard');
});

after(async () => {
  if (vite) await vite.close();
});

const AIRPORT = { code: 'MCT', name: 'Muscat International', flag: '🇴🇲' };

function renderCard(data) {
  return renderToStaticMarkup(AirportCard({ airport: AIRPORT, data }));
}

test('stale card: grey "No recent data (last: …)" with no percentage', () => {
  const html = renderCard({
    preConflictAvg: 211,
    todayTotal: 341,
    daily: [{ date: '2026-04-12', total: 391, departures: 192, arrivals: 199, source: 'aerodatabox' }],
  });
  assert.ok(html.includes('No recent data (last: 12 Apr 2026)'), `html was: ${html}`);
  assert.ok(!html.includes('%'), `stale card must not show a percentage: ${html}`);
  assert.ok(!html.includes('Operational') && !html.includes('Partial') && !html.includes('Restricted'), `stale card must not show a status label: ${html}`);
  assert.ok(html.includes('Today: 341 scheduled'), `html was: ${html}`);
});

test('fresh card: shows the percentage from the newest usable row', () => {
  const yesterday = new Date(Date.now() - DAY_MS).toISOString().slice(0, 10);
  const html = renderCard({
    preConflictAvg: 211,
    todayTotal: 341,
    daily: [
      { date: yesterday, total: 341, departures: 161, arrivals: 180, regions: {}, flights: [], source: 'fr24-schedule', provisional: true },
      { date: yesterday, total: 220, departures: null, arrivals: null, regions: { 'Middle East': 84 }, source: 'muscatairport.co.om' },
    ],
  });
  assert.ok(html.includes('104%'), `html was: ${html}`);
  assert.ok(html.includes('Yesterday: 220 flights'), `html was: ${html}`);
  assert.ok(html.includes('Baseline: 211/day'), `html was: ${html}`);
  assert.ok(html.includes('Today: 341 scheduled'), `html was: ${html}`);
});

test('fresh but not yesterday: shows the row date instead of "Yesterday"', () => {
  const twoDaysAgo = new Date(Date.now() - 2 * DAY_MS).toISOString().slice(0, 10);
  const html = renderCard({
    preConflictAvg: 211,
    daily: [{ date: twoDaysAgo, total: 200, source: 'aerodatabox' }],
  });
  const label = formatFlightDate(twoDaysAgo);
  assert.ok(html.includes(`${label}: 200 flights`), `html was: ${html}`);
  assert.ok(!html.includes('Yesterday'), `html was: ${html}`);
});

test('no usable row at all: "No recent data" without a date', () => {
  const html = renderCard({ preConflictAvg: 211, daily: [{ date: '2026-06-01', total: 100, regions: {}, flights: [] }] });
  assert.ok(html.includes('No recent data'), `html was: ${html}`);
  assert.ok(!html.includes('(last:'), `html was: ${html}`);
  assert.ok(!html.includes('%'), `html was: ${html}`);
});
