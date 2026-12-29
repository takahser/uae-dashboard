/**
 * Behaviour tests for scripts/fetch-bonds.js environment handling.
 *
 * Runs the script as a child process with --import tests/helpers/stub-fetch.mjs
 * (fetch is stubbed, every URL is recorded in FETCH_LOG) and an explicit env
 * so keys from the developer's shell cannot leak in. BONDS_OUTPUT_FILE keeps
 * the run out of the tracked public/data-bonds.json.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const script = join(repoRoot, 'scripts', 'fetch-bonds.js');
const stub = pathToFileURL(join(__dirname, 'helpers', 'stub-fetch.mjs')).href;

const SERIES_IDS = ['DGS10', 'IRLTLT01DEM156N', 'IUDMNPY', 'IRLTLT01JPM156N'];

function makeRunDir() {
  const dir = mkdtempSync(join(tmpdir(), 'fetch-bonds-test-'));
  return {
    dir,
    outFile: join(dir, 'data-bonds.json'),
    logFile: join(dir, 'fetch.log'),
  };
}

function runFetch(env) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--import', stub, script],
      { env, cwd: repoRoot },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })
    );
  });
}

function readLog(logFile) {
  return existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
}

test('FRED_API_KEY unset: exits 1 before any request', async () => {
  const { outFile, logFile } = makeRunDir();
  const r = await runFetch({ BONDS_OUTPUT_FILE: outFile, FETCH_LOG: logFile });

  assert.strictEqual(r.code, 1);
  assert.ok(r.stderr.includes('FRED_API_KEY is not set'), `stderr was: ${r.stderr}`);
  assert.strictEqual(readLog(logFile), '');
});

test('FRED_API_KEY empty: exits 1 before any request', async () => {
  const { outFile, logFile } = makeRunDir();
  const r = await runFetch({ FRED_API_KEY: '', BONDS_OUTPUT_FILE: outFile, FETCH_LOG: logFile });

  assert.strictEqual(r.code, 1);
  assert.ok(r.stderr.includes('FRED_API_KEY is not set'), `stderr was: ${r.stderr}`);
  assert.strictEqual(readLog(logFile), '');
});

test('FRED set, EODHD unset: skips top-up, writes all 4 series', async () => {
  const { outFile, logFile } = makeRunDir();
  const r = await runFetch({
    FRED_API_KEY: 'dummy-fred-key',
    BONDS_OUTPUT_FILE: outFile,
    FETCH_LOG: logFile,
  });

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  assert.ok(
    r.stdout.includes('EODHD top-up skipped: EODHD_API_KEY is not set'),
    `stdout was: ${r.stdout}`
  );
  assert.ok(!r.stdout.includes('EODHD top-up: no new dates to fill'), `stdout was: ${r.stdout}`);
  assert.ok(!readLog(logFile).includes('eodhd'), 'no eodhd URL should be requested');

  const out = JSON.parse(readFileSync(outFile, 'utf8'));
  assert.deepStrictEqual(out.series.map(s => s.id), SERIES_IDS);
});

test('FRED set, EODHD empty: skips top-up, writes all 4 series', async () => {
  const { outFile, logFile } = makeRunDir();
  const r = await runFetch({
    FRED_API_KEY: 'dummy-fred-key',
    EODHD_API_KEY: '',
    BONDS_OUTPUT_FILE: outFile,
    FETCH_LOG: logFile,
  });

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  assert.ok(
    r.stdout.includes('EODHD top-up skipped: EODHD_API_KEY is not set'),
    `stdout was: ${r.stdout}`
  );
  assert.ok(!readLog(logFile).includes('eodhd'), 'no eodhd URL should be requested');

  const out = JSON.parse(readFileSync(outFile, 'utf8'));
  assert.deepStrictEqual(out.series.map(s => s.id), SERIES_IDS);
});

test('both keys set: requests 4 eodhd URLs, no skip line', async () => {
  const { outFile, logFile } = makeRunDir();
  const r = await runFetch({
    FRED_API_KEY: 'dummy-fred-key',
    EODHD_API_KEY: 'dummy-eodhd-key',
    BONDS_OUTPUT_FILE: outFile,
    FETCH_LOG: logFile,
  });

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  assert.ok(
    !r.stdout.includes('EODHD top-up skipped: EODHD_API_KEY is not set'),
    `stdout was: ${r.stdout}`
  );
  const eodhdHits = readLog(logFile).split('\n').filter(l => l.includes('eodhd')).length;
  assert.strictEqual(eodhdHits, 4, `expected 4 eodhd requests, log was:\n${readLog(logFile)}`);

  const out = JSON.parse(readFileSync(outFile, 'utf8'));
  assert.deepStrictEqual(out.series.map(s => s.id), SERIES_IDS);
});
