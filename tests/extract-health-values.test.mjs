/**
 * Tests for scripts/extract-health-values.py (CHO-1782).
 *
 * The script reads paths relative to the working directory, so each test
 * builds a fixture tree in a temp dir and runs python3 with that cwd.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const script = join(__dirname, '..', 'scripts', 'extract-health-values.py');

function makeRunDir(files) {
  const dir = mkdtempSync(join(tmpdir(), 'extract-health-test-'));
  for (const [name, data] of Object.entries(files)) {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data));
  }
  return dir;
}

function run(mode, cwd, env = {}) {
  return execFileSync('python3', [script, mode], { cwd, env: { ...process.env, ...env }, encoding: 'utf8' });
}

function flightsFile(rows) {
  return { airport: 'X', preConflictAvg: 100, daily: rows };
}

const ROW = (date, extra = {}) => ({ date, departures: 1, arrivals: 1, total: 2, source: 'test', ...extra });

test('bonds: BONDS_DATA_DATE is the newest observation across all series', () => {
  const dir = makeRunDir({
    'public/data-bonds.json': {
      series: [
        { id: 'DGS10', data: [{ date: '2026-12-17', value: 5.0 }, { date: '2026-12-20', value: 5.1 }] },
        { id: 'IUDMNPY', data: [{ date: '2026-12-22', value: 1.0 }] },
      ],
    },
  });
  const out = run('bonds', dir);
  assert.ok(out.includes('BONDS_DATA_DATE="2026-12-22"'), out);
  assert.ok(out.includes('BONDS_NEW="5.1"'), out);
});

test('flights: airport date is the newest usable daily row before today', () => {
  const dir = makeRunDir({
    'public/data-flights-dxb.json': flightsFile([
      ROW('2026-04-01'),
      { date: '2026-04-02', total: 2 },                       // no source → excluded
      ROW('2026-04-05', { provisional: true }),               // newer but provisional → excluded
      ROW('2999-01-01'),                                      // future → excluded
      ROW('2026-04-03'),                                      // newest usable
    ]),
    'public/data-flights-auh.json': flightsFile([
      ROW('2026-04-03'),
      { date: '2026-04-04', total: 'NaNish' },                // non-numeric total → excluded
      ROW('2026-04-02'),
    ]),
    'public/data-flights-dwc.json': flightsFile([ROW('2026-04-02')]),
    'public/data-flights-mct.json': flightsFile([ROW('2026-12-29')]),
    'public/data-flights-doh.json': flightsFile([ROW('2026-04-12')]),
    'public/data-flights-tlv.json': flightsFile([ROW('2026-04-03')]),
  });
  const out = run('flights', dir);
  assert.ok(out.includes('FLIGHT_DXB_DATE="2026-04-03"'), out);
  assert.ok(out.includes('FLIGHT_AUH_DATE="2026-04-03"'), out);
  // OTHERS is the oldest of DWC/MCT/DOH/TLV.
  assert.ok(out.includes('FLIGHT_OTHERS_DATE="2026-04-02"'), out);
});

test('flights: OTHERS is empty when any of the four airports has no usable row', () => {
  const dir = makeRunDir({
    'public/data-flights-dxb.json': flightsFile([ROW('2026-04-03')]),
    'public/data-flights-auh.json': flightsFile([ROW('2026-04-03')]),
    'public/data-flights-dwc.json': flightsFile([ROW('2026-04-02')]),
    'public/data-flights-mct.json': flightsFile([{ date: '2026-04-02', total: 2 }]), // no source
    'public/data-flights-doh.json': flightsFile([ROW('2026-04-12')]),
    'public/data-flights-tlv.json': flightsFile([ROW('2026-04-03')]),
  });
  const out = run('flights', dir);
  assert.ok(out.includes('FLIGHT_DXB_DATE="2026-04-03"'), out);
  assert.ok(out.includes('FLIGHT_OTHERS_DATE=""'), out);
});

test('market: statuses come from the status file; missing entries are failed', () => {
  const dir = makeRunDir({
    'public/data-market.json': { quotes: { 'BZ=F': { price: 80, previousClose: 79 } } },
  });
  writeFileSync(join(dir, 'status.json'), JSON.stringify({ brent: 'failed', oman: 'ok' }));
  const out = run('market', dir, { MARKET_STATUS_FILE: join(dir, 'status.json') });
  assert.ok(out.includes('BRENT_STATUS="failed"'), out);
  assert.ok(out.includes('OMAN_STATUS="ok"'), out);
  assert.ok(out.includes('WTI_STATUS="failed"'), out);
  assert.ok(out.includes('DUBAI_STATUS="failed"'), out);
  assert.ok(out.includes('BRENT_NEW="80"'), out);
});

test('market: a missing status file reports every source as failed', () => {
  const dir = makeRunDir({});
  const out = run('market', dir, { MARKET_STATUS_FILE: join(dir, 'missing.json') });
  for (const id of ['BRENT', 'WTI', 'NATGAS', 'ARAMCO', 'FRONTLINE', 'STNG', 'RTX', 'LMT', 'DUBAI', 'OMAN']) {
    assert.ok(out.includes(`${id}_STATUS="failed"`), `${id} should be failed:\n${out}`);
  }
});
