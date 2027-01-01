/**
 * Behaviour tests for .github/scripts/log-official-flights.mjs (CHO-1782).
 *
 * Runs the script as a child process with --import
 * tests/helpers/stub-official-flights-fetch.mjs (airport APIs stubbed),
 * VERIFY_DIR pointing at a temp directory and OFFICIAL_FLIGHT_RETRY_DELAYS
 * shortened to 1ms so retries are instant.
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
const script = join(repoRoot, '.github', 'scripts', 'log-official-flights.mjs');
const stub = pathToFileURL(join(__dirname, 'helpers', 'stub-official-flights-fetch.mjs')).href;

const TODAY = new Date().toISOString().slice(0, 10);

function makeRunDir() {
  const dir = mkdtempSync(join(tmpdir(), 'official-flights-test-'));
  return dir;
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

function baseEnv(dir, mode) {
  return {
    VERIFY_DIR: dir,
    OFFICIAL_FLIGHT_RETRY_DELAYS: '1,1,1',
    STUB_OFFICIAL_MODE: mode,
    FETCH_LOG: join(dir, 'fetch.log'),
  };
}

test('DOH timing out on every attempt: DXB saved, DOH log unchanged, exit 1', async () => {
  const dir = makeRunDir();
  const dohLog = join(dir, 'flight-log-DOH.json');
  const original = JSON.stringify({ airport: 'DOH', entries: [{ date: '2026-01-01', total: 5 }], lastUpdated: '2026-01-01T00:00:00.000Z' }) + '\n';
  writeFileSync(dohLog, original);

  const r = await run(baseEnv(dir, 'doh-timeout-always'));

  assert.strictEqual(r.code, 1, `expected exit 1, stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  // DXB was fetched and saved even though DOH later failed.
  const dxb = JSON.parse(readFileSync(join(dir, 'flight-log-DXB.json'), 'utf8'));
  const dxbToday = dxb.entries.filter(e => e.date === TODAY);
  assert.strictEqual(dxbToday.length, 1, 'DXB entry for today missing');
  assert.strictEqual(dxbToday[0].total, 2);
  // DOH timed out on all attempts → its log file is byte-identical.
  assert.strictEqual(readFileSync(dohLog, 'utf8'), original, 'DOH log must be unchanged');
  const attempts = readFileSync(join(dir, 'fetch.log'), 'utf8').split('\n').filter(l => l.includes('dohahamadairport')).length;
  assert.strictEqual(attempts, 4, `expected 4 DOH attempts (1 + 3 retries), got ${attempts}`);
});

test('DOH one timeout then success: saved and DOH not counted as failed', async () => {
  const dir = makeRunDir();

  const r = await run(baseEnv(dir, 'doh-timeout-once'));

  assert.strictEqual(r.code, 1, `JED/AUH still fail in this stub, stdout:\n${r.stdout}`);
  const doh = JSON.parse(readFileSync(join(dir, 'flight-log-DOH.json'), 'utf8'));
  const dohToday = doh.entries.filter(e => e.date === TODAY);
  assert.strictEqual(dohToday.length, 1, 'DOH entry for today missing');
  assert.strictEqual(dohToday[0].total, 4);
  const failedLine = (r.stdout + '\n' + r.stderr).split('\n').find(l => l.startsWith('Failed airports:'));
  assert.ok(failedLine, `no "Failed airports:" line in output:\n${r.stdout}\n${r.stderr}`);
  assert.ok(!failedLine.includes('DOH'), `DOH must not be listed as failed: ${failedLine}`);
  assert.ok(failedLine.includes('JED') && failedLine.includes('AUH'), `expected JED+AUH failed: ${failedLine}`);
});

test('JED 403: not retried, no zero row written, exit 1', async () => {
  const dir = makeRunDir();

  const r = await run(baseEnv(dir, 'jed-403'));

  assert.strictEqual(r.code, 1, `expected exit 1, stdout:\n${r.stdout}`);
  // 403 is not retryable: exactly one JED request (DEPARTURE), then the
  // airport fails fast.
  const jedHits = readFileSync(join(dir, 'fetch.log'), 'utf8').split('\n').filter(l => l.includes('kaia.sa')).length;
  assert.strictEqual(jedHits, 1, `expected 1 JED request, got ${jedHits}`);
  // No zero row must be stored for JED.
  assert.ok(!existsSync(join(dir, 'flight-log-JED.json')), 'JED must not get a log file');
  assert.ok(
    (r.stdout + r.stderr).includes('JED: FAILED'),
    `expected JED failure in output:\n${r.stdout}\n${r.stderr}`
  );
});
