/**
 * Behaviour tests for .github/scripts/correct-yesterday-flights.js.
 *
 * Runs the script as a child process with --import tests/helpers/stub-flight-fetch.mjs
 * (AeroDataBox responses stubbed; ADB_STATUS / ADB_FAIL_WINDOWS simulate the
 * mixed 403/429 failures seen in the 2026-12-29 run) and FLIGHTS_DATA_DIR
 * pointing at temp data files.
 *
 * The script paces itself (~1.5s per airport × 9 airports), so each test takes
 * ~15s. The stored rows are for "yesterday" in UTC, computed the same way the
 * script computes it.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const script = join(repoRoot, '.github', 'scripts', 'correct-yesterday-flights.js');
const stub = pathToFileURL(join(__dirname, 'helpers', 'stub-flight-fetch.mjs')).href;

const YESTERDAY = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

function makeRunDir(files) {
  const dir = mkdtempSync(join(tmpdir(), 'correct-yesterday-test-'));
  for (const [name, data] of Object.entries(files)) {
    writeFileSync(join(dir, name), JSON.stringify(data, null, 2) + '\n');
  }
  return dir;
}

function fileWithYesterdayRow(row) {
  return { airportName: 'Test', preConflictAvg: 100, daily: [row] };
}

function yesterdayRow(extra = {}) {
  return { date: YESTERDAY, departures: 100, arrivals: 100, total: 200, ...extra };
}

function run(env, args = []) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--import', stub, script, ...args],
      { env, cwd: repoRoot },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })
    );
  });
}

const BASE_ENV = (dir) => ({
  RAPIDAPI_KEY: 'dummy-key',
  FLIGHTS_DATA_DIR: dir,
  FETCH_LOG: join(dir, 'fetch.log'),
});

test('every request 403: exits 1, prints All airports failed, no Corrections applied, file unchanged', async () => {
  const dir = makeRunDir({ 'data-flights-dxb.json': fileWithYesterdayRow(yesterdayRow()) });
  const before = readFileSync(join(dir, 'data-flights-dxb.json'), 'utf8');

  const r = await run({ ...BASE_ENV(dir), ADB_STATUS: '403' });

  assert.strictEqual(r.code, 1, `stdout was: ${r.stdout}`);
  assert.ok(r.stdout.includes('All airports failed'), `stdout was: ${r.stdout}`);
  assert.ok(!r.stdout.includes('Corrections applied'), `stdout was: ${r.stdout}`);
  assert.strictEqual(readFileSync(join(dir, 'data-flights-dxb.json'), 'utf8'), before);
});

test('one window failing fails the airport and leaves the stored row unchanged', async () => {
  const dir = makeRunDir({ 'data-flights-dxb.json': fileWithYesterdayRow(yesterdayRow()) });
  const before = readFileSync(join(dir, 'data-flights-dxb.json'), 'utf8');

  const r = await run({ ...BASE_ENV(dir), ADB_FAIL_WINDOWS: 'AM' });

  assert.strictEqual(r.code, 1, `stdout was: ${r.stdout}`);
  assert.ok(r.stdout.includes('All airports failed'), `stdout was: ${r.stdout}`);
  assert.ok(r.stderr.includes('AM window failed'), `stderr was: ${r.stderr}`);
  assert.strictEqual(readFileSync(join(dir, 'data-flights-dxb.json'), 'utf8'), before);
});

test('both windows succeeding corrects the counts and labels the row aerodatabox', async () => {
  // ADB_COUNTS=OMDB:4:5 → each window 4 departures + 5 arrivals → day totals 8/10/18
  const dir = makeRunDir({ 'data-flights-dxb.json': fileWithYesterdayRow(yesterdayRow()) });

  const r = await run({ ...BASE_ENV(dir), ADB_COUNTS: 'OMDB:4:5' });

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  assert.ok(r.stdout.includes('Corrections applied'), `stdout was: ${r.stdout}`);
  assert.ok(r.stdout.includes('1 corrected'), `stdout was: ${r.stdout}`);

  const data = JSON.parse(readFileSync(join(dir, 'data-flights-dxb.json'), 'utf8'));
  const row = data.daily.find((d) => d.date === YESTERDAY);
  assert.strictEqual(row.departures, 8);
  assert.strictEqual(row.arrivals, 10);
  assert.strictEqual(row.total, 18);
  assert.strictEqual(row.source, 'aerodatabox');
  assert.ok(!('provisional' in row), 'provisional must be removed');
  assert.strictEqual(row.corrected, true);

  const audit = JSON.parse(readFileSync(join(dir, 'data-flights-audit.json'), 'utf8'));
  assert.strictEqual(audit.corrections.length, 1);
  assert.strictEqual(audit.corrections[0].iata, 'DXB');
});

test('equal counts: row is relabelled aerodatabox (provisional dropped, regions reset), status unchanged', async () => {
  // Day totals 8/10/18 with ADB_COUNTS=OMDB:4:5 — equal to the stored values.
  const fr24Row = yesterdayRow({
    departures: 8, arrivals: 10, total: 18,
    regions: {}, flights: [], source: 'fr24-schedule', provisional: true,
  });
  const mctRow = yesterdayRow({
    departures: 8, arrivals: 10, total: 18,
    regions: { Europe: 5, 'Middle East': 13 }, source: 'muscatairport.co.om',
  });
  const dir = makeRunDir({
    'data-flights-dxb.json': fileWithYesterdayRow(fr24Row),
    'data-flights-mct.json': fileWithYesterdayRow(mctRow),
  });

  const r = await run({ ...BASE_ENV(dir), ADB_COUNTS: 'OMDB:4:5,OOMS:4:5' });

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  assert.ok(!r.stdout.includes('Corrections applied'), `stdout was: ${r.stdout}`);
  assert.ok(r.stdout.includes('No corrections needed'), `stdout was: ${r.stdout}`);
  assert.ok(r.stdout.includes('2 unchanged'), `stdout was: ${r.stdout}`);

  const dxb = JSON.parse(readFileSync(join(dir, 'data-flights-dxb.json'), 'utf8')).daily[0];
  assert.strictEqual(dxb.source, 'aerodatabox');
  assert.ok(!('provisional' in dxb), 'provisional must be removed');
  assert.strictEqual(dxb.total, 18);

  const mct = JSON.parse(readFileSync(join(dir, 'data-flights-mct.json'), 'utf8')).daily[0];
  assert.strictEqual(mct.source, 'aerodatabox');
  assert.deepStrictEqual(mct.regions, {}, 'regions must reset when the source changes');
  assert.ok(!('corrected' in mct), 'relabel-only must not set corrected');
});

test('zero total from API is treated as a failure', async () => {
  const dir = makeRunDir({ 'data-flights-dxb.json': fileWithYesterdayRow(yesterdayRow()) });
  const before = readFileSync(join(dir, 'data-flights-dxb.json'), 'utf8');

  const r = await run({ ...BASE_ENV(dir), ADB_EMPTY_CODES: 'OMDB' });

  assert.strictEqual(r.code, 1, `stdout was: ${r.stdout}`);
  assert.ok(r.stdout.includes('All airports failed'), `stdout was: ${r.stdout}`);
  assert.strictEqual(readFileSync(join(dir, 'data-flights-dxb.json'), 'utf8'), before);
});

test('--dry-run always exits 0 and writes nothing', async () => {
  const dir = makeRunDir({ 'data-flights-dxb.json': fileWithYesterdayRow(yesterdayRow()) });
  const before = readFileSync(join(dir, 'data-flights-dxb.json'), 'utf8');

  const r = await run({ ...BASE_ENV(dir), ADB_STATUS: '403' }, ['--dry-run']);

  assert.strictEqual(r.code, 0, `stdout was: ${r.stdout}`);
  assert.ok(r.stdout.includes('DRY-RUN'), `stdout was: ${r.stdout}`);
  assert.strictEqual(readFileSync(join(dir, 'data-flights-dxb.json'), 'utf8'), before);
});
