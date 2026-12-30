/**
 * Behaviour tests for .github/scripts/sync-kb-to-tweet-cache.mjs.
 *
 * Builds a throwaway KB sqlite database (newest received_at controlled by the
 * test), runs the sync script as a child process with KB_DB and
 * TWEET_CACHE_DIR pointed at temp dirs, and asserts the cache files are
 * written or left untouched.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const script = join(repoRoot, '.github', 'scripts', 'sync-kb-to-tweet-cache.mjs');

const COUNTRIES = ['uae', 'bahrain', 'kuwait', 'qatar', 'saudi', 'israel', 'iran'];

function makeKbDb(newestReceivedAt) {
  const dir = mkdtempSync(join(tmpdir(), 'sync-kb-test-'));
  const dbPath = join(dir, 'kb.db');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE tweet_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tweet_id TEXT UNIQUE NOT NULL,
      author_id TEXT,
      author_handle TEXT,
      content TEXT NOT NULL,
      received_at TEXT NOT NULL
    )
  `);
  if (newestReceivedAt) {
    const insert = db.prepare('INSERT INTO tweet_queue (tweet_id, author_handle, content, received_at) VALUES (?, ?, ?, ?)');
    insert.run('2030000000000000001', 'modgovae', 'UAE MoD update', newestReceivedAt);
  }
  db.close();
  return { dir, dbPath };
}

function makeRun() {
  const dir = mkdtempSync(join(tmpdir(), 'sync-kb-run-'));
  const cacheDir = join(dir, 'tweet-cache');
  mkdirSync(cacheDir, { recursive: true });
  return { dir, cacheDir };
}

function runSync(env) {
  return new Promise((resolve) => {
    execFile(process.execPath, [script], { env, cwd: repoRoot }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr });
    });
  });
}

test('KB whose newest row is 4 days old: exit 1, the date is printed, no cache file written', async () => {
  const kb = makeKbDb(new Date(Date.now() - 4 * 24 * 3600 * 1000).toISOString());
  const run = makeRun();

  const r = await runSync({ KB_DB: kb.dbPath, TWEET_CACHE_DIR: run.cacheDir });

  assert.strictEqual(r.code, 1);
  assert.match(r.stderr, /newest received_at is /, `stderr was: ${r.stderr}`);
  assert.strictEqual(readdirSync(run.cacheDir).length, 0, 'no cache file may be written');
});

test('empty tweet_queue: exit 1, no cache file written', async () => {
  const kb = makeKbDb(null);
  const run = makeRun();

  const r = await runSync({ KB_DB: kb.dbPath, TWEET_CACHE_DIR: run.cacheDir });

  assert.strictEqual(r.code, 1);
  assert.match(r.stderr, /tweet_queue is empty/);
  assert.strictEqual(readdirSync(run.cacheDir).length, 0);
});

test('fresh KB: exit 0, one fresh cache file per country', async () => {
  const kb = makeKbDb(new Date().toISOString());
  const run = makeRun();

  const r = await runSync({ KB_DB: kb.dbPath, TWEET_CACHE_DIR: run.cacheDir });

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  for (const c of COUNTRIES) {
    const p = join(run.cacheDir, `${c}.json`);
    assert.ok(existsSync(p), `${c}.json written`);
    const cache = JSON.parse(readFileSync(p, 'utf8'));
    assert.strictEqual(cache.country, c);
    assert.ok(cache.fetchedAt, 'fetchedAt stamped');
  }
});
