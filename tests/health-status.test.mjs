/**
 * Unit tests for src/lib/healthStatus.js (CHO-1782).
 *
 * getStatus takes an optional `now` so every rule can be pinned to a fixed
 * instant: 2026-12-26 is a Saturday, 2026-12-28 a Monday, 2026-12-29 a
 * Tuesday.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { getStatus, relativeTime } from '../src/lib/healthStatus.js';

const SATURDAY = Date.parse('2026-12-26T12:00:00Z'); // weekend, mon-fri source → "market closed"
const MONDAY = Date.parse('2026-12-28T12:00:00Z');
const TUESDAY = Date.parse('2026-12-29T12:00:00Z');

const MARKET_SRC = {
  stale_after_hours: 2,
  market_hours_only: true,
  trading_days: 'mon-fri',
};

test('error: failed market source is red on a Saturday (error beats market closed)', () => {
  const st = getStatus({
    ...MARKET_SRC,
    last_updated: '2026-12-20T00:00:00Z',
    last_error_at: '2026-12-26T10:00:00Z',
  }, SATURDAY);
  assert.strictEqual(st.status, 'error');
  assert.strictEqual(st.dot, '#EF4444');
  assert.match(st.label, /^last error /);
});

test('error: a failure with no success at all is red', () => {
  const st = getStatus({ last_error_at: '2026-12-26T10:00:00Z' }, SATURDAY);
  assert.strictEqual(st.status, 'error');
});

test('error: an event source with a failure is red, not ok-by-event', () => {
  const st = getStatus({
    type: 'event',
    last_updated: '2026-12-20T00:00:00Z',
    last_error_at: '2026-12-25T00:00:00Z',
  }, SATURDAY);
  assert.strictEqual(st.status, 'error');
});

test('an active override still wins over an error', () => {
  const st = getStatus({
    ...MARKET_SRC,
    last_updated: '2026-12-20T00:00:00Z',
    last_error_at: '2026-12-26T10:00:00Z',
    override: { until: '2027-01-01T00:00:00Z', note: 'source maintenance' },
  }, SATURDAY);
  assert.strictEqual(st.status, 'override');
});

test('a success after the failure clears the error state', () => {
  const st = getStatus({
    ...MARKET_SRC,
    last_updated: '2026-12-26T11:00:00Z',
    last_error_at: '2026-12-26T10:00:00Z',
  }, SATURDAY);
  assert.strictEqual(st.status, 'closed', 'Saturday + fresh data → market closed, not error');
});

test('bonds threshold: 11-day-old data is red on a weekday', () => {
  const st = getStatus({
    stale_after_hours: 144,
    market_hours_only: true,
    trading_days: 'mon-fri',
    last_updated: '2026-12-17T00:00:00Z',
  }, MONDAY);
  assert.strictEqual(st.status, 'critical');
});

test('bonds threshold: Friday data viewed the following Tuesday is green', () => {
  const st = getStatus({
    stale_after_hours: 144,
    market_hours_only: true,
    trading_days: 'mon-fri',
    last_updated: '2026-12-25T00:00:00Z',
  }, TUESDAY);
  assert.strictEqual(st.status, 'ok');
});

test('fresh data on a trading day is ok', () => {
  const st = getStatus({
    ...MARKET_SRC,
    last_updated: '2026-12-28T11:00:00Z',
  }, MONDAY);
  assert.strictEqual(st.status, 'ok');
});

test('event source without a failure keeps event semantics', () => {
  const st = getStatus({
    type: 'event',
    last_updated: '2026-12-26T11:00:00Z',
    stale_after_hours: 36,
  }, SATURDAY);
  assert.strictEqual(st.status, 'ok');
});

test('relativeTime formats pinned instants', () => {
  const now = Date.parse('2026-12-26T12:00:00Z');
  assert.strictEqual(relativeTime(null, now), 'never');
  assert.strictEqual(relativeTime('2026-12-26T11:59:30Z', now), 'just now');
  assert.strictEqual(relativeTime('2026-12-26T11:30:00Z', now), '30 min ago');
  assert.strictEqual(relativeTime('2026-12-26T10:00:00Z', now), '2h ago');
  assert.strictEqual(relativeTime('2026-12-20T12:00:00Z', now), '6 days ago');
});
