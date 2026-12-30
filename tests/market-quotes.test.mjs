/**
 * Unit tests for src/lib/marketQuotes.js — the quote mapping used by
 * useMarketData. The `stale` flag (set by scripts/update-market.py when a
 * fetch fails and the last known price is carried over) must reach the
 * market panel.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const { mapQuotes } = await import(join(__dirname, '..', 'src', 'lib', 'marketQuotes.js'));

test('does not throw on missing input', () => {
  assert.deepStrictEqual(mapQuotes(undefined), {});
  assert.deepStrictEqual(mapQuotes(null), {});
  assert.deepStrictEqual(mapQuotes('nope'), {});
  assert.deepStrictEqual(mapQuotes(42), {});
});

test('passes stale: true through', () => {
  const mapped = mapQuotes({ 'BZ=F': { symbol: 'BZ=F', price: 70.12, stale: true } });
  assert.strictEqual(mapped['BZ=F'].stale, true);
});

test('stale is false when the field is absent', () => {
  const mapped = mapQuotes({ 'BZ=F': { symbol: 'BZ=F', price: 70.12 } });
  assert.strictEqual(mapped['BZ=F'].stale, false);
});

test('stale stays false for non-true values', () => {
  const mapped = mapQuotes({
    'BZ=F': { symbol: 'BZ=F', stale: 'yes' },
    'CL=F': { symbol: 'CL=F', stale: 1 },
    'NG=F': { symbol: 'NG=F', stale: false },
  });
  assert.strictEqual(mapped['BZ=F'].stale, false);
  assert.strictEqual(mapped['CL=F'].stale, false);
  assert.strictEqual(mapped['NG=F'].stale, false);
});

test('copies the quote fields the panel reads', () => {
  const raw = {
    'BZ=F': {
      symbol: 'BZ=F', name: 'Brent Crude (EU)', price: 70.12, change: 0.5,
      changePercent: 0.72, previousClose: 69.62, source: 'Yahoo Finance',
      note: 'n', stale: true, extra: 'dropped',
    },
  };
  const mapped = mapQuotes(raw);
  assert.deepStrictEqual(mapped['BZ=F'], {
    symbol: 'BZ=F',
    name: 'Brent Crude (EU)',
    price: 70.12,
    change: 0.5,
    changePercent: 0.72,
    previousClose: 69.62,
    source: 'Yahoo Finance',
    note: 'n',
    stale: true,
  });
});

test('skips non-object quote entries', () => {
  const mapped = mapQuotes({ 'BZ=F': null, 'CL=F': 7, 'NG=F': { symbol: 'NG=F' } });
  assert.deepStrictEqual(Object.keys(mapped), ['NG=F']);
});
