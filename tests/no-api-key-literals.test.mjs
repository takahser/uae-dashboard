/**
 * Fails when an API key literal is added to a tracked file under scripts/,
 * src/ or .github/, or when .env is tracked again. Only `file:line` is
 * reported on failure — never the offending line's content.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');

const PATTERN = /API_KEY\s*(=|\|\||\?\?)\s*['"][A-Za-z0-9._-]{16,}|^\s*(export\s+)?[A-Z_]*API_KEY=[A-Za-z0-9._-]{16,}\s*$/;

function trackedFiles() {
  return execFileSync('git', ['ls-files'], { cwd: repoRoot, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
}

test('no API key literals in tracked source files', () => {
  const files = execFileSync(
    'git',
    ['ls-files', '--', 'scripts', 'src', '.github', '.env.example'],
    { cwd: repoRoot, encoding: 'utf8' }
  )
    .split('\n')
    .filter(Boolean);

  const findings = [];
  for (const file of files) {
    const lines = readFileSync(join(repoRoot, file), 'utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (PATTERN.test(lines[i])) findings.push(`${file}:${i + 1}`);
    }
  }
  assert.deepStrictEqual(findings, [], `API key literals found at:\n${findings.join('\n')}`);
});

test('.env is not tracked', () => {
  assert.ok(!trackedFiles().includes('.env'), '.env must not be tracked');
});

test('.env is git-ignored', () => {
  const out = execFileSync('git', ['check-ignore', '.env'], { cwd: repoRoot, encoding: 'utf8' }).trim();
  assert.strictEqual(out, '.env');
});

// The fake key is built at runtime so no literal appears in this file.
const fake = 'a1'.repeat(12);

test('pattern matches a quoted literal after =', () => {
  assert.ok(PATTERN.test(`const FRED_API_KEY = '${fake}';`));
  assert.ok(PATTERN.test(`const RAPIDAPI_KEY = "${fake}";`));
});

test('pattern matches a quoted literal after || and ??', () => {
  assert.ok(PATTERN.test(`const FRED_API_KEY = process.env.FRED_API_KEY || '${fake}';`));
  assert.ok(PATTERN.test(`const EODHD_API_KEY = process.env.EODHD_API_KEY ?? '${fake}';`));
});

test('pattern matches a dotenv line with a value', () => {
  assert.ok(PATTERN.test(`EODHD_API_KEY=${fake}`));
  assert.ok(PATTERN.test(`  export RAPIDAPI_KEY=${fake}  `));
});

test('pattern does not match safe lines', () => {
  assert.ok(!PATTERN.test('const FRED_API_KEY = process.env.FRED_API_KEY;'));
  assert.ok(!PATTERN.test('EODHD_API_KEY='));
  assert.ok(!PATTERN.test('EODHD_API_KEY: ${{ secrets.EODHD_API_KEY }}'));
});
