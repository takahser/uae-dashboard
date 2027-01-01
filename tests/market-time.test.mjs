/**
 * Unit tests for the market panel "last updated" label helper.
 * Uses Node.js built-in test runner.
 * Run: node --test tests/market-time.test.mjs
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatUpdated } from '../src/lib/marketTime.js';

const NOW = new Date('2026-12-30T12:00:00Z');
const OPTS = { now: NOW, timeZone: 'UTC' };

describe('formatUpdated', () => {
  it('shows the time only when the data is up to 5 minutes old', () => {
    const { text, isStale } = formatUpdated(new Date('2026-12-30T11:58:00Z'), OPTS);
    assert.equal(text, '11:58');
    assert.equal(isStale, false);
  });

  it('shows the time only at exactly 5 minutes old (boundary is not stale)', () => {
    const { text, isStale } = formatUpdated(new Date('2026-12-30T11:55:00Z'), OPTS);
    assert.equal(text, '11:55');
    assert.equal(isStale, false);
  });

  it('prefixes "Stale — " when the data is over 5 minutes but up to 24 hours old', () => {
    const { text, isStale } = formatUpdated(new Date('2026-12-30T09:00:00Z'), OPTS);
    assert.equal(text, 'Stale — 09:00');
    assert.equal(isStale, true);
  });

  it('keeps "Stale — " with the time only at exactly 24 hours old (boundary gets no date)', () => {
    const { text, isStale } = formatUpdated(new Date('2026-12-29T12:00:00Z'), OPTS);
    assert.equal(text, 'Stale — 12:00');
    assert.equal(isStale, true);
  });

  it('adds the date when the data is over 24 hours old', () => {
    const { text, isStale } = formatUpdated(new Date('2026-12-28T09:33:11Z'), OPTS);
    assert.equal(text, 'Stale — 28 Dec 09:33');
    assert.equal(isStale, true);
  });

  it('treats a future date as fresh and shows the time only', () => {
    const { text, isStale } = formatUpdated(new Date('2026-12-30T13:00:00Z'), OPTS);
    assert.equal(text, '13:00');
    assert.equal(isStale, false);
  });

  it('returns no label for a missing date', () => {
    assert.deepEqual(formatUpdated(null, OPTS), { text: null, isStale: false });
    assert.deepEqual(formatUpdated(undefined, OPTS), { text: null, isStale: false });
  });

  it('returns no label for an invalid date', () => {
    assert.deepEqual(formatUpdated(new Date('not-a-date'), OPTS), { text: null, isStale: false });
    assert.deepEqual(formatUpdated(new Date(NaN), OPTS), { text: null, isStale: false });
  });

  it('does not throw and returns no label when called without arguments', () => {
    assert.deepEqual(formatUpdated(), { text: null, isStale: false });
  });

  it('uses the visitor time zone when none is given', () => {
    const { text, isStale } = formatUpdated(new Date('2026-12-30T11:58:00Z'), { now: NOW });
    assert.match(text, /^\d{1,2}:\d{2}$/);
    assert.equal(isStale, false);
  });

  it('accepts now as a timestamp or ISO string', () => {
    const fromNumber = formatUpdated(new Date('2026-12-30T11:58:00Z'), { now: NOW.getTime(), timeZone: 'UTC' });
    assert.equal(fromNumber.text, '11:58');
    const fromString = formatUpdated(new Date('2026-12-30T11:58:00Z'), { now: NOW.toISOString(), timeZone: 'UTC' });
    assert.equal(fromString.text, '11:58');
  });
});
