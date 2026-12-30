/**
 * Unit tests for src/lib/hormuzStatus.js — the pure display logic behind the
 * Hormuz page header. Runs in Node (no React/Leaflet needed).
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  getLatestMeasurement,
  getLatestManualEstimate,
  getLatestManualStatus,
  getDaysSinceClosure,
  getStatusEvents,
  summarizeHormuz,
} from '../src/lib/hormuzStatus.js';

const NOW = new Date('2026-12-30T12:00:00Z');

test('measurement 2 days old is fresh, 5 days old is stale', () => {
  const fresh = getLatestMeasurement([{ date: '2026-12-28', ships: 4, tankers: null }], NOW);
  assert.strictEqual(fresh.stale, false);
  assert.strictEqual(fresh.ships, 4);
  assert.strictEqual(fresh.tankers, null);

  const stale = getLatestMeasurement([{ date: '2026-12-25', ships: 4, tankers: 2 }], NOW);
  assert.strictEqual(stale.stale, true);
  assert.strictEqual(stale.tankers, 2);
});

test('null rows are skipped and array order does not matter', () => {
  const rows = [
    { date: '2026-12-29', ships: null, tankers: null, notes: 'No AIS data.', auto: true },
    { date: '2026-12-30', ships: null, tankers: null, notes: 'No AIS data.', auto: true },
    { date: '2026-12-23', ships: 1, tankers: 0, notes: 'AIS: 1 vessels detected.', auto: true },
    { date: '2026-12-24', ships: null, tankers: null, notes: 'No AIS data.', auto: true },
  ];
  const m = getLatestMeasurement(rows, NOW);
  assert.strictEqual(m.date, '2026-12-23');
  assert.strictEqual(m.ships, 1);
  assert.strictEqual(m.stale, true);
});

test('manual estimate is never taken from an auto row', () => {
  const rows = [
    { date: '2026-03-25', ships: 5, oil_mbpd: 0.0, status: 'critical', tollPassage: true },
    { date: '2026-04-01', ships: 9, oil_mbpd: 9.9, status: 'critical', tollPassage: true, auto: true },
  ];
  const est = getLatestManualEstimate(rows);
  assert.strictEqual(est.date, '2026-03-25');
  assert.strictEqual(est.oilMbpd, 0.0);
});

test('manual status picks the newest row with a status and keeps tollPassage', () => {
  const rows = [
    { date: '2026-03-20', status: 'critical', tollPassage: true, ships: 0 },
    { date: '2026-03-25', status: 'critical', tollPassage: true, ships: 5 },
    { date: '2026-12-30', ships: null, notes: 'No AIS data.', auto: true },
  ];
  const s = getLatestManualStatus(rows);
  assert.strictEqual(s.date, '2026-03-25');
  assert.strictEqual(s.status, 'critical');
  assert.strictEqual(s.tollPassage, true);
  assert.strictEqual(s.ships, 5);
});

test('days since closure measures from the first critical row, not a row count', () => {
  const rows = [
    { date: '2026-03-01', status: 'disrupted' },
    { date: '2026-03-02', status: 'critical' },
    { date: '2026-03-03', status: 'critical' },
  ];
  assert.strictEqual(getDaysSinceClosure(rows, NOW), 303);
  assert.strictEqual(getDaysSinceClosure([], NOW), null);
});

test('rows without a status create no events', () => {
  const rows = [
    { date: '2026-03-01', status: 'disrupted', tollPassage: false },
    { date: '2026-03-02', status: 'critical', tollPassage: false },
    { date: '2026-03-03', status: 'critical', tollPassage: true },
    { date: '2026-03-26', ships: 9, tankers: null, notes: 'AIS: 9 vessels detected.', auto: true },
  ];
  const events = getStatusEvents(rows);
  const dates = events.map((e) => e.date);
  assert.deepStrictEqual(dates, ['2026-03-02', '2026-03-03']);
  assert.deepStrictEqual(events[0].events.map((e) => e.value), ['critical']);
  assert.deepStrictEqual(events[1].events.map((e) => e.value), ['toll']);
});

test('empty data does not throw', () => {
  const s = summarizeHormuz([], NOW);
  assert.strictEqual(s.measurement, null);
  assert.strictEqual(s.manualEstimate, null);
  assert.strictEqual(s.manualStatus, null);
  assert.strictEqual(s.daysSinceClosure, null);
  assert.deepStrictEqual(s.statusEvents, []);
  assert.strictEqual(summarizeHormuz(undefined, NOW).measurement, null);
});
