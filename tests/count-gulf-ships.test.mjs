/**
 * Behaviour tests for scripts/count-gulf-ships.py.
 *
 * The script is run as a child process with a temporary working directory
 * (it reads public/data-substitution.json via a relative path) and a fake
 * `websockets` module on PYTHONPATH whose recv() serves scripted frames from
 * FAKE_AIS_FRAMES. No network access.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const script = join(repoRoot, 'scripts', 'count-gulf-ships.py');
const fakeWsDir = join(__dirname, 'helpers', 'ais-websocket');
const substitutionSrc = join(repoRoot, 'public', 'data-substitution.json');

function makeRunDir() {
  const dir = mkdtempSync(join(tmpdir(), 'gulf-ships-test-'));
  mkdirSync(join(dir, 'public'), { recursive: true });
  copyFileSync(substitutionSrc, join(dir, 'public', 'data-substitution.json'));
  return dir;
}

function substitutionPath(dir) {
  return join(dir, 'public', 'data-substitution.json');
}

function runCount(dir, frames, { sampleSeconds = 1 } = {}) {
  return new Promise((resolve) => {
    execFile(
      'python3',
      [script],
      {
        cwd: dir,
        env: {
          PATH: process.env.PATH,
          PYTHONPATH: fakeWsDir,
          FAKE_AIS_FRAMES: JSON.stringify(frames),
          SAMPLE_SECONDS: String(sampleSeconds),
          AISSTREAM_API_KEY: 'test-key',
        },
      },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })
    );
  });
}

function positionReport(mmsi, lat, lng, shipType = undefined) {
  const meta = { MMSI: mmsi, latitude: lat, longitude: lng };
  if (shipType !== undefined) meta.ShipType = shipType;
  return JSON.stringify({ Message: { PositionReport: {} }, MetaData: meta });
}

test('empty stream: exit 1, reason on stderr, nothing on stdout, substitution untouched', async () => {
  const dir = makeRunDir();
  const before = readFileSync(substitutionPath(dir));

  const r = await runCount(dir, []);

  assert.strictEqual(r.code, 1);
  assert.strictEqual(r.stdout, '');
  assert.match(r.stderr, /no PositionReport/, `stderr was: ${r.stderr}`);
  assert.ok(readFileSync(substitutionPath(dir)).equals(before), 'data-substitution.json was modified');
});

test('error frame: exit 1, error text on stderr, nothing on stdout, substitution untouched', async () => {
  const dir = makeRunDir();
  const before = readFileSync(substitutionPath(dir));

  const r = await runCount(dir, [JSON.stringify({ error: 'stream shutting down for maintenance' })]);

  assert.strictEqual(r.code, 1);
  assert.strictEqual(r.stdout, '');
  assert.ok(r.stderr.includes('stream shutting down for maintenance'), `stderr was: ${r.stderr}`);
  assert.ok(readFileSync(substitutionPath(dir)).equals(before), 'data-substitution.json was modified');
});

test('3 vessels in Gulf box, none near Yanbu: counts, null Yanbu, substitution untouched', async () => {
  const dir = makeRunDir();
  const before = readFileSync(substitutionPath(dir));

  const frames = [
    positionReport(111111111, 26.5, 52.0),
    positionReport(222222222, 25.0, 55.0),
    positionReport(333333333, 28.0, 50.0),
    // A non-PositionReport frame is counted as a frame but not a position report
    JSON.stringify({ Message: { ShipStaticData: {} }, MetaData: {} }),
  ];
  const r = await runCount(dir, frames);

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const result = JSON.parse(r.stdout);
  assert.strictEqual(result.ships, 3);
  assert.strictEqual(result.tankers, null, 'no integer ShipType seen, tankers must be null');
  assert.strictEqual(result.yanbu_ships, null, 'empty region must be null, not 0');
  assert.strictEqual(result.yanbu_tankers, null);
  assert.ok(result.position_reports >= 3, `position_reports was: ${result.position_reports}`);
  assert.strictEqual(result.messages_received, 4);
  assert.ok(readFileSync(substitutionPath(dir)).equals(before), 'data-substitution.json was modified');
});

test('vessel with integer ShipType 80-89 counts as tanker', async () => {
  const dir = makeRunDir();

  const frames = [
    positionReport(111111111, 26.5, 52.0, 85),
    positionReport(222222222, 25.0, 55.0, 70),
  ];
  const r = await runCount(dir, frames);

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const result = JSON.parse(r.stdout);
  assert.strictEqual(result.ships, 2);
  assert.strictEqual(result.tankers, 1);
});

test('Yanbu coverage updates substitution live count and history', async () => {
  const dir = makeRunDir();

  const frames = [positionReport(444444444, 24.0, 38.0)]; // inside YANBU_BBOX
  const r = await runCount(dir, frames);

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const result = JSON.parse(r.stdout);
  assert.strictEqual(result.ships, null, 'Gulf box empty this sample');
  assert.strictEqual(result.yanbu_ships, 1);

  const sub = JSON.parse(readFileSync(substitutionPath(dir), 'utf8'));
  assert.strictEqual(sub.routes.yanbu.live_vessel_count, 1);
  const today = new Date().toISOString().slice(0, 10);
  const todayEntry = sub.routes.yanbu.history.filter((h) => h.date === today);
  assert.strictEqual(todayEntry.length, 1, `expected one history entry for ${today}`);
  assert.strictEqual(todayEntry[0].vessel_count, 1);
});
