/**
 * Behaviour tests for scripts/fetch-flights-fr24.js.
 *
 * Runs the script as a child process with --import tests/helpers/stub-flight-fetch.mjs
 * (fetch is stubbed; FR24_FAIL_CODES / FR24_THROW_CODES simulate outages) and
 * FLIGHTS_DATA_DIR pointing at a temp copy of the data files, so the tracked
 * public/ files are never touched.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const script = join(repoRoot, 'scripts', 'fetch-flights-fr24.js');
const stub = pathToFileURL(join(__dirname, 'helpers', 'stub-flight-fetch.mjs')).href;

const CODES = ['dxb', 'auh', 'dwc', 'mct', 'doh', 'tlv'];
const TODAY = new Date().toISOString().slice(0, 10);

function makeRunDir(files) {
  const dir = mkdtempSync(join(tmpdir(), 'fetch-flights-fr24-test-'));
  for (const [name, data] of Object.entries(files)) {
    writeFileSync(join(dir, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n');
  }
  return dir;
}

function baseFile(extra = {}) {
  return {
    airportName: 'Test Airport',
    preConflictAvg: 100,
    todayTotal: 0,
    daily: [{ date: '2026-01-05', departures: 90, arrivals: 95, total: 185, regions: {}, flights: [] }],
    ...extra,
  };
}

function allBaseFiles() {
  const files = {};
  for (const code of CODES) files[`data-flights-${code}.json`] = baseFile();
  return files;
}

function readJson(dir, name) {
  return JSON.parse(readFileSync(join(dir, name), 'utf8'));
}

function todayRow(dir, code) {
  const data = readJson(dir, `data-flights-${code}.json`);
  return data.daily.find((d) => d.date === TODAY);
}

function run(env) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--import', stub, script],
      { env, cwd: repoRoot },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })
    );
  });
}

test('one airport 403: its file stays byte-identical, others are processed, exit 0', async () => {
  const files = allBaseFiles();
  const dir = makeRunDir(files);
  const auhBefore = readFileSync(join(dir, 'data-flights-auh.json'), 'utf8');

  const r = await run({
    FLIGHTS_DATA_DIR: dir,
    FETCH_LOG: join(dir, 'fetch.log'),
    FR24_FAIL_CODES: 'AUH',
    FR24_COUNTS: 'DXB:10:20',
  });

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  assert.strictEqual(readFileSync(join(dir, 'data-flights-auh.json'), 'utf8'), auhBefore, 'failed airport file must be untouched');
  assert.ok(existsSync(join(dir, 'fetch.log')), 'stub should have logged requests');

  const dxb = todayRow(dir, 'dxb');
  assert.deepStrictEqual(dxb, {
    date: TODAY,
    departures: 10,
    arrivals: 20,
    total: 30,
    regions: {},
    flights: [],
    source: 'fr24-schedule',
    provisional: true,
  });
  assert.strictEqual(readJson(dir, 'data-flights-dxb.json').todayTotal, 30);
});

test('all airports fail: files untouched, exit 1', async () => {
  const files = allBaseFiles();
  const dir = makeRunDir(files);
  const before = Object.fromEntries(
    CODES.map((c) => [c, readFileSync(join(dir, `data-flights-${c}.json`), 'utf8')])
  );

  const r = await run({
    FLIGHTS_DATA_DIR: dir,
    FETCH_LOG: join(dir, 'fetch.log'),
    FR24_FAIL_CODES: 'DXB,AUH,DWC,MCT,DOH,TLV',
  });

  assert.strictEqual(r.code, 1, `stdout was: ${r.stdout}`);
  assert.ok(r.stdout.includes('airports failed'), `stdout was: ${r.stdout}`);
  for (const c of CODES) {
    assert.strictEqual(readFileSync(join(dir, `data-flights-${c}.json`), 'utf8'), before[c]);
  }
});

test('fetch throwing for one airport: that file untouched, exit 0', async () => {
  const files = allBaseFiles();
  const dir = makeRunDir(files);
  const dwcBefore = readFileSync(join(dir, 'data-flights-dwc.json'), 'utf8');

  const r = await run({
    FLIGHTS_DATA_DIR: dir,
    FETCH_LOG: join(dir, 'fetch.log'),
    FR24_THROW_CODES: 'DWC',
  });

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  assert.strictEqual(readFileSync(join(dir, 'data-flights-dwc.json'), 'utf8'), dwcBefore);
  assert.ok(todayRow(dir, 'dxb'), 'other airports should still be processed');
});

test('invalid JSON and missing schedule section count as failures, not zeros', async () => {
  const files = allBaseFiles();
  const dir = makeRunDir(files);
  const dohBefore = readFileSync(join(dir, 'data-flights-doh.json'), 'utf8');
  const tlvBefore = readFileSync(join(dir, 'data-flights-tlv.json'), 'utf8');

  const r = await run({
    FLIGHTS_DATA_DIR: dir,
    FETCH_LOG: join(dir, 'fetch.log'),
    FR24_INVALID_JSON_CODES: 'DOH',
    FR24_NO_SECTION_CODES: 'TLV',
  });

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  assert.strictEqual(readFileSync(join(dir, 'data-flights-doh.json'), 'utf8'), dohBefore);
  assert.strictEqual(readFileSync(join(dir, 'data-flights-tlv.json'), 'utf8'), tlvBefore);
  assert.ok(todayRow(dir, 'dxb'), 'unaffected airports should still be processed');
});

test('MCT: official row for today unchanged, todayTotal updated', async () => {
  const officialRow = {
    date: TODAY,
    departures: 161,
    arrivals: 180,
    total: 341,
    regions: { 'Middle East': 84, Europe: 14, 'South Asia': 53, Unknown: 55, Africa: 10, 'Asia-Pacific': 4 },
    source: 'muscatairport.co.om',
  };
  const files = allBaseFiles();
  files['data-flights-mct.json'] = baseFile({ todayTotal: 0, daily: [officialRow] });
  const dir = makeRunDir(files);

  const r = await run({
    FLIGHTS_DATA_DIR: dir,
    FETCH_LOG: join(dir, 'fetch.log'),
    FR24_COUNTS: 'MCT:50:60',
  });

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const mct = readJson(dir, 'data-flights-mct.json');
  assert.deepStrictEqual(mct.daily.find((d) => d.date === TODAY), officialRow, 'official row must be unchanged');
  assert.strictEqual(mct.todayTotal, 110);
  assert.strictEqual(mct.todayArrivals, 60);
  assert.strictEqual(mct.todayDepartures, 50);
});

test("today's unlabelled row is updated and labelled; other-source rows are left alone", async () => {
  const files = allBaseFiles();
  files['data-flights-dxb.json'] = baseFile({
    daily: [{ date: TODAY, departures: 1, arrivals: 2, total: 3, regions: {}, flights: [] }],
  });
  const aerodataboxRow = { date: TODAY, departures: 7, arrivals: 8, total: 15, regions: { Europe: 15 }, source: 'aerodatabox' };
  files['data-flights-doh.json'] = baseFile({ daily: [aerodataboxRow] });
  const dir = makeRunDir(files);

  const r = await run({
    FLIGHTS_DATA_DIR: dir,
    FETCH_LOG: join(dir, 'fetch.log'),
    FR24_COUNTS: 'DXB:10:20',
  });

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  assert.deepStrictEqual(todayRow(dir, 'dxb'), {
    date: TODAY,
    departures: 10,
    arrivals: 20,
    total: 30,
    regions: {},
    flights: [],
    source: 'fr24-schedule',
    provisional: true,
  });
  assert.deepStrictEqual(todayRow(dir, 'doh'), aerodataboxRow, 'non-FR24 source rows must not be touched');
});
