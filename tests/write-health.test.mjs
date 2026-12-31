/**
 * Behaviour tests for scripts/write-health.py (CHO-1782).
 *
 * The script uses paths relative to the working directory, so each test runs
 * python3 in a fresh temp dir and inspects the public/health files written
 * there.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const script = join(__dirname, '..', 'scripts', 'write-health.py');

function run(args, cwd) {
  return new Promise((resolve) => {
    execFile('python3', [script, ...args], { cwd, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr });
    });
  });
}

function makeRunDir() {
  return mkdtempSync(join(tmpdir(), 'write-health-test-'));
}

function readHealth(cwd, id) {
  return JSON.parse(readFileSync(join(cwd, 'public', 'health', `${id}.json`), 'utf8'));
}

test('failed on a missing file: created without last_updated, with last_error_at, no history', async () => {
  const dir = makeRunDir();
  const r = await run(['bonds', '--status', 'failed', '--new-value', '5.04'], dir);
  assert.strictEqual(r.code, 0, r.stderr);
  const data = readHealth(dir, 'bonds');
  assert.ok(!('last_updated' in data), 'failed file must not have last_updated');
  assert.ok(data.last_error_at, 'failed file must have last_error_at');
  assert.ok(!existsSync(join(dir, 'public', 'health', 'history', 'bonds.json')), 'failed write must add no history');
});

test('failed on an existing file keeps last_updated and sets last_error_at', async () => {
  const dir = makeRunDir();
  mkdirSync(join(dir, 'public', 'health'), { recursive: true });
  writeFileSync(join(dir, 'public', 'health', 'bonds.json'), JSON.stringify({
    label: 'Bond Market Yields', stale_after_hours: 36, id: 'bonds',
    last_updated: '2026-12-20T00:00:00Z', override: { until: '2027-01-01T00:00:00Z', note: 'keep me' },
  }));
  const r = await run(['bonds', '--status', 'failed'], dir);
  assert.strictEqual(r.code, 0, r.stderr);
  const data = readHealth(dir, 'bonds');
  assert.strictEqual(data.last_updated, '2026-12-20T00:00:00Z');
  assert.ok(data.last_error_at);
  assert.deepStrictEqual(data.override, { until: '2027-01-01T00:00:00Z', note: 'keep me' });
});

test('a later ok sets last_updated and removes last_error_at', async () => {
  const dir = makeRunDir();
  await run(['bonds', '--status', 'failed'], dir);
  assert.ok(readHealth(dir, 'bonds').last_error_at);
  const r = await run(['bonds', '--status', 'ok'], dir);
  assert.strictEqual(r.code, 0, r.stderr);
  const data = readHealth(dir, 'bonds');
  assert.ok(data.last_updated, 'ok must set last_updated');
  assert.ok(!('last_error_at' in data), 'ok must remove last_error_at');
});

test('--data-date 2026-12-17 gives last_updated 2026-12-17T00:00:00Z', async () => {
  const dir = makeRunDir();
  const r = await run(['bonds', '--status', 'ok', '--data-date', '2026-12-17'], dir);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(readHealth(dir, 'bonds').last_updated, '2026-12-17T00:00:00Z');
});

test('--data-date with a datetime keeps the instant, normalised to Z', async () => {
  const dir = makeRunDir();
  const r = await run(['bonds', '--status', 'ok', '--data-date', '2026-12-17T14:30:00+04:00'], dir);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(readHealth(dir, 'bonds').last_updated, '2026-12-17T10:30:00Z');
});

test('a future --data-date is replaced with now', async () => {
  const dir = makeRunDir();
  const r = await run(['bonds', '--status', 'ok', '--data-date', '2999-01-01'], dir);
  assert.strictEqual(r.code, 0, r.stderr);
  const stamped = Date.parse(readHealth(dir, 'bonds').last_updated);
  const skew = Math.abs(Date.now() - stamped);
  assert.ok(skew < 60_000, `expected last_updated near now, got ${stamped}`);
});

test('empty --data-date is recorded as failed with a stderr reason', async () => {
  const dir = makeRunDir();
  const r = await run(['bonds', '--status', 'ok', '--data-date', ''], dir);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stderr, /invalid --data-date/);
  const data = readHealth(dir, 'bonds');
  assert.ok(!('last_updated' in data));
  assert.ok(data.last_error_at);
});

test('invalid --data-date is recorded as failed with a stderr reason', async () => {
  const dir = makeRunDir();
  const r = await run(['bonds', '--status', 'ok', '--data-date', 'not-a-date'], dir);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stderr, /invalid --data-date/);
  const data = readHealth(dir, 'bonds');
  assert.ok(!('last_updated' in data));
  assert.ok(data.last_error_at);
});

test('SOURCES_CONFIG stale_after_hours wins over the existing file; other fields survive', async () => {
  const dir = makeRunDir();
  mkdirSync(join(dir, 'public', 'health'), { recursive: true });
  writeFileSync(join(dir, 'public', 'health', 'bonds.json'), JSON.stringify({
    label: 'Bond Market Yields', stale_after_hours: 36, id: 'bonds',
    last_updated: '2026-12-20T00:00:00Z', override: { until: '2027-01-01T00:00:00Z', note: 'keep me' },
  }));
  const r = await run(['bonds', '--status', 'ok'], dir);
  assert.strictEqual(r.code, 0, r.stderr);
  const data = readHealth(dir, 'bonds');
  assert.strictEqual(data.stale_after_hours, 144, 'config threshold must replace the file value');
  assert.strictEqual(data.label, 'Bond Market Yields', 'existing label must be preserved');
  assert.deepStrictEqual(data.override, { until: '2027-01-01T00:00:00Z', note: 'keep me' });
});

test('ok stamps history when --new-value is given', async () => {
  const dir = makeRunDir();
  const r = await run(['bonds', '--status', 'ok', '--new-value', '5.04', '--method', 'test'], dir);
  assert.strictEqual(r.code, 0, r.stderr);
  const history = JSON.parse(readFileSync(join(dir, 'public', 'health', 'history', 'bonds.json'), 'utf8'));
  assert.strictEqual(history.length, 1);
  assert.strictEqual(history[0].new_value, '5.04');
});

test('new verify_* ids exist in SOURCES_CONFIG with a 72h flights threshold', async () => {
  const dir = makeRunDir();
  const r = await run(['verify_dwc', '--status', 'ok'], dir);
  assert.strictEqual(r.code, 0, r.stderr);
  const data = readHealth(dir, 'verify_dwc');
  assert.strictEqual(data.category, 'flights');
  assert.strictEqual(data.stale_after_hours, 72);
});
