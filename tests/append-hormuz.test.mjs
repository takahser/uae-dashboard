/**
 * Behaviour tests for scripts/append-hormuz.py.
 *
 * Runs the script as a child process in a temporary working directory with its
 * own src/data/hormuz.json fixture and a stubbed AIS result file pointed to by
 * GULF_SHIPS_FILE. Covers the mandatory repair of legacy auto rows and the
 * append rules for new rows.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const script = join(repoRoot, 'scripts', 'append-hormuz.py');

const FIXTURE = [
  // Manual rows — must never change
  { date: '2026-03-24', ships: 0, tankers: 0, oil_mbpd: 0.0, status: 'critical', notes: 'AIS: no vessels detected. Selective transit regime continues.', tollPassage: true },
  { date: '2026-03-25', ships: 5, tankers: 0, oil_mbpd: 0.0, status: 'critical', notes: 'AIS: 5 vessels detected. Selective transit regime continues.', tollPassage: true },
  // Legacy auto rows (exact old notes pattern, no `auto`) — repair targets
  { date: '2026-03-26', ships: 9, tankers: 0, oil_mbpd: 0.0, status: 'critical', notes: 'AIS: 9 vessels detected.', tollPassage: true },
  { date: '2026-03-27', ships: 0, tankers: 0, oil_mbpd: 0.0, status: 'critical', notes: 'AIS: 0 vessels detected.', tollPassage: true },
];

function makeRunDir() {
  const dir = mkdtempSync(join(tmpdir(), 'append-hormuz-test-'));
  mkdirSync(join(dir, 'src', 'data'), { recursive: true });
  writeFileSync(join(dir, 'src', 'data', 'hormuz.json'), JSON.stringify(FIXTURE, null, 2));
  return dir;
}

function hormuzPath(dir) {
  return join(dir, 'src', 'data', 'hormuz.json');
}

function readRows(dir) {
  return JSON.parse(readFileSync(hormuzPath(dir), 'utf8'));
}

function runAppend(dir, gulfResult) {
  const gulfFile = join(dir, 'gulf-ships.json');
  if (gulfResult !== undefined) {
    writeFileSync(gulfFile, JSON.stringify(gulfResult));
  }
  return new Promise((resolve) => {
    execFile(
      'python3',
      [script],
      {
        cwd: dir,
        env: {
          PATH: process.env.PATH,
          GULF_SHIPS_FILE: gulfFile,
        },
      },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })
    );
  });
}

test('ships null: no row appended, legacy rows repaired, second run byte-identical', async () => {
  const dir = makeRunDir();

  const r1 = await runAppend(dir, { ships: null, tankers: null });
  assert.strictEqual(r1.code, 0, `stderr was: ${r1.stderr}`);

  const rows = readRows(dir);
  assert.strictEqual(rows.length, FIXTURE.length, 'no row should be appended without AIS data');

  const nonZeroLegacy = rows.find((r) => r.date === '2026-03-26');
  assert.strictEqual(nonZeroLegacy.ships, 9);
  assert.strictEqual(nonZeroLegacy.auto, true);
  assert.strictEqual(nonZeroLegacy.tankers, null);
  assert.strictEqual(nonZeroLegacy.notes, 'AIS: 9 vessels detected.');
  assert.ok(!('oil_mbpd' in nonZeroLegacy), 'oil_mbpd must be removed');
  assert.ok(!('status' in nonZeroLegacy), 'status must be removed');
  assert.ok(!('tollPassage' in nonZeroLegacy), 'tollPassage must be removed');

  const zeroLegacy = rows.find((r) => r.date === '2026-03-27');
  assert.strictEqual(zeroLegacy.ships, null);
  assert.strictEqual(zeroLegacy.tankers, null);
  assert.strictEqual(zeroLegacy.auto, true);
  assert.strictEqual(zeroLegacy.notes, 'No AIS data.');

  // Manual rows untouched
  const manualA = rows.find((r) => r.date === '2026-03-24');
  const manualB = rows.find((r) => r.date === '2026-03-25');
  assert.deepStrictEqual(manualA, FIXTURE[0]);
  assert.deepStrictEqual(manualB, FIXTURE[1]);

  // Idempotent: a second run changes nothing
  const before = readFileSync(hormuzPath(dir));
  const r2 = await runAppend(dir, { ships: null, tankers: null });
  assert.strictEqual(r2.code, 0, `stderr was: ${r2.stderr}`);
  assert.ok(readFileSync(hormuzPath(dir)).equals(before), 'second run must leave the file byte-identical');
});

test('positive ships + position_reports: one auto row appended, no constants', async () => {
  const dir = makeRunDir();
  const today = new Date().toISOString().slice(0, 10);

  const r1 = await runAppend(dir, { ships: 3, tankers: null, position_reports: 5, messages_received: 6 });
  assert.strictEqual(r1.code, 0, `stderr was: ${r1.stderr}`);

  const rows = readRows(dir);
  const added = rows.find((r) => r.date === today);
  assert.ok(added, `expected a row for ${today}`);
  assert.strictEqual(added.ships, 3);
  assert.strictEqual(added.tankers, null);
  assert.strictEqual(added.auto, true);
  assert.strictEqual(added.notes, 'AIS: 3 vessels detected.');
  assert.ok(!('oil_mbpd' in added));
  assert.ok(!('status' in added));
  assert.ok(!('tollPassage' in added));

  // Same UTC date: nothing more is added
  const before = readFileSync(hormuzPath(dir));
  const r2 = await runAppend(dir, { ships: 3, tankers: null, position_reports: 5 });
  assert.strictEqual(r2.code, 0, `stderr was: ${r2.stderr}`);
  const rows2 = readRows(dir);
  assert.strictEqual(rows2.filter((r) => r.date === today).length, 1);
  assert.ok(readFileSync(hormuzPath(dir)).equals(before), 'second run must leave the file byte-identical');
});

test('ships 0 with position_reports: no row appended (repair still runs)', async () => {
  const dir = makeRunDir();

  const r = await runAppend(dir, { ships: 0, tankers: 0, position_reports: 3 });
  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);

  const rows = readRows(dir);
  assert.strictEqual(rows.length, FIXTURE.length, 'a 0 count must not be appended');
  assert.ok(rows.every((r) => r.date !== new Date().toISOString().slice(0, 10) || r.auto === true));
  // The repair half of the script still ran
  assert.strictEqual(rows.find((r) => r.date === '2026-03-26').auto, true);
});

test('missing gulf file: repair still runs, no append', async () => {
  const dir = makeRunDir();
  const gulfFile = join(dir, 'gulf-ships.json');
  assert.ok(!existsSync(gulfFile));

  const r = await runAppend(dir, undefined);
  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);

  const rows = readRows(dir);
  assert.strictEqual(rows.length, FIXTURE.length);
  assert.strictEqual(rows.find((r) => r.date === '2026-03-27').notes, 'No AIS data.');
});
