/**
 * Behaviour tests for scripts/repair-flight-sources.mjs.
 *
 * Runs the script as a child process against FLIGHTS_DATA_DIR temp fixtures
 * covering every row type in the repair table, then re-runs it to prove
 * idempotence (no file is rewritten when nothing needs to change).
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const script = join(repoRoot, 'scripts', 'repair-flight-sources.mjs');

function makeRunDir(files) {
  const dir = mkdtempSync(join(tmpdir(), 'repair-flight-sources-test-'));
  for (const [name, data] of Object.entries(files)) {
    writeFileSync(join(dir, name), JSON.stringify(data, null, 2) + '\n');
  }
  return dir;
}

function run(dir) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [script],
      { env: { FLIGHTS_DATA_DIR: dir }, cwd: repoRoot },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })
    );
  });
}

const FIXTURE_ROWS = {
  // unlabelled + corrected → aerodatabox
  correctedUnlabelled: { date: '2026-04-04', departures: 241, arrivals: 235, total: 476, regions: {}, flights: [], corrected: true, correctedAt: '2026-04-05T08:14:09.808Z' },
  // unlabelled, not corrected → fr24-schedule + provisional
  fr24Unlabelled: { date: '2026-06-01', departures: 533, arrivals: 595, total: 1128, regions: {}, flights: [] },
  // corrected official-label MCT row → aerodatabox + regions {}
  mctCorrected: { date: '2026-12-01', departures: 150, arrivals: 160, total: 310, regions: { Europe: 30, 'Middle East': 100 }, source: 'muscatairport.co.om', corrected: true, correctedAt: '2026-12-02T08:00:00.000Z' },
  // official row whose total was overwritten: Σregions (84+14+53+55+10+4=220) ≠ 341
  mctOverwritten: { date: '2026-12-29', departures: 161, arrivals: 180, total: 341, regions: { 'Middle East': 84, Europe: 14, 'South Asia': 53, Unknown: 55, Africa: 10, 'Asia-Pacific': 4 }, source: 'muscatairport.co.om' },
  // official row already consistent (Σregions = total) → untouched
  mctConsistent: { date: '2026-12-28', departures: 174, arrivals: 170, total: 344, regions: { Europe: 30, 'Middle East': 100, 'South Asia': 80, Unknown: 60, Africa: 40, 'Asia-Pacific': 34 }, source: 'muscatairport.co.om' },
  // already-labelled rows → untouched
  aerodataboxRow: { date: '2026-04-12', total: 391, departures: 192, arrivals: 199, regions: { Europe: 122, 'South Asia': 112, 'Middle East': 399, Africa: 135, 'Asia-Pacific': 18, Americas: 6 }, source: 'aerodatabox', corrected: true },
  dohRow: { date: '2026-03-01', total: 700, departures: 350, arrivals: 350, regions: { Europe: 200 }, source: 'dohahamadairport.com' },
  // unlabelled OpenSky-merge shape (no flights array) → untouched
  openskyRow: { date: '2026-05-01', departures: 2, arrivals: 1, total: 3, regions: { 'Middle East': 2, 'Asia-Pacific': 1 } },
};

function fixtureFile() {
  return { airportName: 'Test', preConflictAvg: 211, daily: Object.values(FIXTURE_ROWS) };
}

test('repairs each row type per the table', async () => {
  const dir = makeRunDir({ 'data-flights-mct.json': fixtureFile() });

  const r = await run(dir);
  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);

  const daily = JSON.parse(readFileSync(join(dir, 'data-flights-mct.json'), 'utf8')).daily;
  const byDate = Object.fromEntries(daily.map((row) => [row.date, row]));

  // unlabelled + corrected → aerodatabox
  assert.strictEqual(byDate['2026-04-04'].source, 'aerodatabox');
  assert.ok(!('provisional' in byDate['2026-04-04']));

  // unlabelled, not corrected → fr24-schedule + provisional
  assert.strictEqual(byDate['2026-06-01'].source, 'fr24-schedule');
  assert.strictEqual(byDate['2026-06-01'].provisional, true);

  // corrected official-label row → aerodatabox, regions reset
  assert.strictEqual(byDate['2026-12-01'].source, 'aerodatabox');
  assert.deepStrictEqual(byDate['2026-12-01'].regions, {});

  // overwritten official row: total = Σregions, split unrecoverable → null
  assert.strictEqual(byDate['2026-12-29'].total, 220);
  assert.strictEqual(byDate['2026-12-29'].departures, null);
  assert.strictEqual(byDate['2026-12-29'].arrivals, null);
  assert.strictEqual(byDate['2026-12-29'].source, 'muscatairport.co.om');

  // consistent official row untouched
  assert.deepStrictEqual(byDate['2026-12-28'], FIXTURE_ROWS.mctConsistent);

  // labelled rows untouched
  assert.deepStrictEqual(byDate['2026-04-12'], FIXTURE_ROWS.aerodataboxRow);
  assert.deepStrictEqual(byDate['2026-03-01'], FIXTURE_ROWS.dohRow);

  // unlabelled OpenSky-merge row untouched (no flights array)
  assert.deepStrictEqual(byDate['2026-05-01'], FIXTURE_ROWS.openskyRow);
});

test('second run changes nothing (idempotent, no rewrites)', async () => {
  const dir = makeRunDir({ 'data-flights-mct.json': fixtureFile() });

  const r1 = await run(dir);
  assert.strictEqual(r1.code, 0, `stderr was: ${r1.stderr}`);
  const afterFirst = readFileSync(join(dir, 'data-flights-mct.json'), 'utf8');

  const r2 = await run(dir);
  assert.strictEqual(r2.code, 0, `stderr was: ${r2.stderr}`);
  assert.ok(r2.stdout.includes('no changes needed'), `stdout was: ${r2.stdout}`);
  assert.strictEqual(readFileSync(join(dir, 'data-flights-mct.json'), 'utf8'), afterFirst);
});

test('file that needs no change is not rewritten', async () => {
  const clean = { airportName: 'Test', preConflictAvg: 100, daily: [FIXTURE_ROWS.mctConsistent, FIXTURE_ROWS.aerodataboxRow] };
  const dir = makeRunDir({ 'data-flights-dxb.json': clean });
  const before = readFileSync(join(dir, 'data-flights-dxb.json'), 'utf8');

  const r = await run(dir);
  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  assert.ok(r.stdout.includes('no changes needed'), `stdout was: ${r.stdout}`);
  assert.strictEqual(readFileSync(join(dir, 'data-flights-dxb.json'), 'utf8'), before);
});
