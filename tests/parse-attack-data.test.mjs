/**
 * Behaviour tests for .github/scripts/parse-attack-data.js.
 *
 * Runs the script as a child process with --import tests/helpers/stub-groq-fetch.mjs
 * (fetch is stubbed, every request is recorded in FETCH_LOG) and an explicit
 * env so keys from the developer's shell cannot leak in. CI=true forces the
 * Groq path. TWEET_CACHE_DIR / ATTACK_DATA_DIR / PARSE_LOG keep the run out of
 * tracked files.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const script = join(repoRoot, '.github', 'scripts', 'parse-attack-data.js');
const stub = pathToFileURL(join(__dirname, 'helpers', 'stub-groq-fetch.mjs')).href;
// Frozen copy of public/data-bahrain.json — the live file is rewritten by the
// daily workflow, so tests must not assert fixed numbers against it
const bahrainFixture = join(__dirname, 'fixtures', 'data-bahrain.json');

const COUNTRIES = ['uae', 'bahrain', 'kuwait', 'qatar', 'saudi', 'israel', 'iran'];
const TODAY = new Date().toISOString().slice(0, 10);

function makeRun() {
  const dir = mkdtempSync(join(tmpdir(), 'parse-attack-test-'));
  const cacheDir = join(dir, 'tweet-cache');
  const dataDir = join(dir, 'data');
  mkdirSync(cacheDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  return { dir, cacheDir, dataDir, logFile: join(dir, 'fetch.log'), parseLog: join(dir, 'parse.log') };
}

function writeCache(run, country, { tweets = [], fetchedAt = new Date().toISOString() } = {}) {
  writeFileSync(join(run.cacheDir, `${country}.json`), JSON.stringify({
    account: '@test', country, fetchedAt, source: 'kb-database', tweetCount: tweets.length, tweets,
  }));
}

function freshCaches(run) {
  for (const c of COUNTRIES) writeCache(run, c);
}

function tweet(hoursAgo, marker) {
  return {
    text: marker || `tweet from ${hoursAgo}h ago`,
    time: new Date(Date.now() - hoursAgo * 3600 * 1000).toISOString(),
    url: 'https://x.com/test/status/1',
    likes: 0,
    retweets: 0,
  };
}

function runParser(env) {
  return new Promise((resolve) => {
    const start = Date.now();
    execFile(process.execPath, ['--import', stub, script], { env, cwd: repoRoot }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr, ms: Date.now() - start });
    });
  });
}

function baseEnv(run, extra = {}) {
  return {
    CI: 'true',
    GROQ_API_KEY: 'dummy-groq-key',
    TWEET_CACHE_DIR: run.cacheDir,
    ATTACK_DATA_DIR: run.dataDir,
    PARSE_LOG: run.parseLog,
    FETCH_LOG: run.logFile,
    ...extra,
  };
}

function readJson(p) {
  return JSON.parse(readFileSync(p, 'utf8'));
}

function fetchLog(run) {
  return existsSync(run.logFile) ? readFileSync(run.logFile, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
}

function dataPath(run, country) {
  return join(run.dataDir, `data-${country}.json`);
}

function parseLogEntries(run) {
  return readJson(run.parseLog);
}

test('Groq 404 for Bahrain only: others processed, Bahrain byte-identical, exit 1', async () => {
  const run = makeRun();
  for (const c of COUNTRIES) writeCache(run, c, { tweets: [tweet(1, `${c} tweet`)] });
  copyFileSync(bahrainFixture, dataPath(run, 'bahrain'));
  const before = readFileSync(dataPath(run, 'bahrain'), 'utf8');

  const r = await runParser(baseEnv(run, { GROQ_STUB_404: 'bahrain' }));

  assert.strictEqual(r.code, 1, `stderr was: ${r.stderr}`);
  assert.strictEqual(readFileSync(dataPath(run, 'bahrain'), 'utf8'), before, 'failed country file must stay byte-identical');
  const log = parseLogEntries(run);
  const bhr = log.find(e => e.country === 'bahrain');
  assert.strictEqual(bhr.status, 'failed');
  assert.match(bhr.reason, /404/);
  for (const c of COUNTRIES.filter(c => c !== 'bahrain')) {
    assert.notStrictEqual(log.find(e => e.country === c).status, 'failed', `${c} must be processed`);
  }
  assert.ok(existsSync(run.parseLog), 'log is written even on failure');
});

test('all countries succeed or have nothing to do: exit 0', async () => {
  const run = makeRun();
  freshCaches(run); // no tweets anywhere → "no new tweets"

  const r = await runParser(baseEnv(run));

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  assert.deepStrictEqual(fetchLog(run), [], 'no Groq request expected');
  for (const e of parseLogEntries(run)) assert.strictEqual(e.status, 'skipped');
});

test('tweets older than the 48h window are not sent', async () => {
  const run = makeRun();
  freshCaches(run);
  writeCache(run, 'uae', { tweets: [tweet(24, 'M24-in-window'), tweet(72, 'M72-out-of-window')] });
  writeFileSync(dataPath(run, 'uae'), JSON.stringify({ daily: [], cumulative: {}, lastUpdated: new Date().toISOString() }));

  const r = await runParser(baseEnv(run, { GROQ_STUB_MODE: 'ok' }));

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const calls = fetchLog(run);
  assert.strictEqual(calls.length, 1, `expected exactly one batch request, got ${calls.length}`);
  assert.match(calls[0].body, /M24-in-window/);
  assert.ok(!calls[0].body.includes('M72-out-of-window'), '72h-old tweet must not be sent');
});

test('stale cache: STALE line, no Groq request for that country, exit 1', async () => {
  const run = makeRun();
  freshCaches(run);
  writeCache(run, 'bahrain', {
    tweets: [tweet(1, 'bahrain tweet')],
    fetchedAt: new Date(Date.now() - 4 * 24 * 3600 * 1000).toISOString(),
  });
  copyFileSync(bahrainFixture, dataPath(run, 'bahrain'));

  const r = await runParser(baseEnv(run));

  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /STALE tweet cache for bahrain: /);
  assert.strictEqual(fetchLog(run).length, 0, 'no Groq request expected for a stale country');
  const bhr = parseLogEntries(run).find(e => e.country === 'bahrain');
  assert.strictEqual(bhr.status, 'failed');
  assert.match(bhr.reason, /stale tweet cache/);
});

test('missing cache file: exit 1', async () => {
  const run = makeRun();
  for (const c of COUNTRIES.filter(c => c !== 'kuwait')) writeCache(run, c);

  const r = await runParser(baseEnv(run));

  assert.strictEqual(r.code, 1);
  const kwt = parseLogEntries(run).find(e => e.country === 'kuwait');
  assert.strictEqual(kwt.status, 'failed');
  assert.match(kwt.reason, /no tweet cache file/);
});

test('missing or invalid fetchedAt: exit 1', async () => {
  const run = makeRun();
  freshCaches(run);
  writeCache(run, 'bahrain', { tweets: [tweet(1)] });
  writeFileSync(join(run.cacheDir, 'bahrain.json'), JSON.stringify({ tweets: [tweet(1)] }));

  let r = await runParser(baseEnv(run));
  assert.strictEqual(r.code, 1);
  assert.match(parseLogEntries(run).find(e => e.country === 'bahrain').reason, /fetchedAt/);

  writeCache(run, 'bahrain', { tweets: [tweet(1)], fetchedAt: 'not-a-date' });
  r = await runParser(baseEnv(run));
  assert.strictEqual(r.code, 1);
  assert.match(parseLogEntries(run).find(e => e.country === 'bahrain').reason, /fetchedAt/);
});

test('429 with retry-after 1 then 200: run succeeds', async () => {
  const run = makeRun();
  for (const c of COUNTRIES) writeCache(run, c, { tweets: [tweet(1, `${c} tweet`)] });

  const entries = [
    { date: TODAY, reportingType: 'intercepted', dronesIntercepted: 2, total: 2, source: 'https://x.com/a/status/1' },
  ];
  const r = await runParser(baseEnv(run, { GROQ_STUB_MODE: '429-then-ok', GROQ_STUB_ENTRIES: JSON.stringify(entries) }));

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const calls = fetchLog(run);
  assert.strictEqual(calls[0].status, 429, 'first request is rate-limited');
  assert.strictEqual(calls[1].status, 200, 'retry succeeds');
  assert.ok(r.ms >= 900, 'the retry-after wait should have happened');
  assert.strictEqual(parseLogEntries(run).find(e => e.country === 'uae').status, 'updated');
});

test('429 with retry-after 600: country fails without waiting', async () => {
  const run = makeRun();
  for (const c of COUNTRIES) writeCache(run, c, { tweets: [tweet(1, `${c} tweet`)] });

  const r = await runParser(baseEnv(run, { GROQ_STUB_MODE: '429-long' }));

  assert.strictEqual(r.code, 1);
  assert.ok(r.ms < 10000, `took ${r.ms}ms — must not wait for the 600s retry-after`);
  const calls = fetchLog(run);
  assert.strictEqual(calls.length, COUNTRIES.length, 'one request per country, no retries');
  for (const e of parseLogEntries(run)) {
    assert.strictEqual(e.status, 'failed');
    assert.match(e.reason, /retry-after 600/);
  }
});

test('429 without a short retry-after: at most 3 retries per batch', async () => {
  const run = makeRun();
  writeCache(run, 'uae', { tweets: [tweet(1, 'uae tweet')] });
  for (const c of COUNTRIES.filter(c => c !== 'uae')) writeCache(run, c);

  const r = await runParser(baseEnv(run, {
    GROQ_STUB_MODE: '429-always',
    GROQ_STUB_404: COUNTRIES.filter(c => c !== 'uae').join(','),
  }));

  assert.strictEqual(r.code, 1);
  const uaeCalls = fetchLog(run).filter(c => /Country: uae/.test(c.body));
  assert.strictEqual(uaeCalls.length, 4, '1 initial request + 3 retries');
  assert.ok(r.ms >= 3000, 'three 1s waits should have happened');
  assert.ok(r.ms < 30000);
  assert.match(parseLogEntries(run).find(e => e.country === 'uae').reason, /gave up after 3 retries/);
});

test('two entries for one new date (5 then 9): one row, total 9, revised', async () => {
  const run = makeRun();
  freshCaches(run);
  writeCache(run, 'uae', { tweets: [tweet(1, 'uae tweet')] });

  const entries = [
    { date: TODAY, reportingType: 'intercepted', ballisticIntercepted: 5, total: 5, source: 'https://x.com/a/status/1' },
    { date: TODAY, reportingType: 'intercepted', ballisticIntercepted: 9, total: 9, source: 'https://x.com/a/status/2' },
  ];
  const r = await runParser(baseEnv(run, { GROQ_STUB_ENTRIES: JSON.stringify(entries) }));

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const uae = readJson(dataPath(run, 'uae'));
  const rows = uae.daily.filter(e => e.date === TODAY);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].total, 9);
  assert.strictEqual(rows[0].revised, true);
  assert.strictEqual(rows[0].source, 'https://x.com/a/status/2');
});

test('two entries for one new date (9 then 5): one row, total 9, not revised', async () => {
  const run = makeRun();
  freshCaches(run);
  writeCache(run, 'uae', { tweets: [tweet(1, 'uae tweet')] });

  const entries = [
    { date: TODAY, reportingType: 'intercepted', ballisticIntercepted: 9, total: 9, source: 'https://x.com/a/status/1' },
    { date: TODAY, reportingType: 'intercepted', ballisticIntercepted: 5, total: 5, source: 'https://x.com/a/status/2' },
  ];
  const r = await runParser(baseEnv(run, { GROQ_STUB_ENTRIES: JSON.stringify(entries) }));

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const rows = readJson(dataPath(run, 'uae')).daily.filter(e => e.date === TODAY);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].total, 9);
  assert.ok(!('revised' in rows[0]), 'row must not be marked revised');
});

test('larger entry for a hand-checked row (Bahrain 2026-03-24) leaves it unchanged', async () => {
  const run = makeRun();
  freshCaches(run);
  writeCache(run, 'bahrain', { tweets: [tweet(1, 'bahrain tweet')] });
  copyFileSync(bahrainFixture, dataPath(run, 'bahrain'));
  const before = readJson(dataPath(run, 'bahrain'));
  const beforeRow = JSON.parse(JSON.stringify(before.daily.find(e => e.date === '2026-03-24')));

  const entries = [
    { date: '2026-03-24', reportingType: 'intercepted', ballisticIntercepted: 99, total: 99, source: 'https://x.com/BDF_Bahrain/status/999' },
  ];
  const r = await runParser(baseEnv(run, { GROQ_STUB_ENTRIES: JSON.stringify(entries) }));

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const after = readJson(dataPath(run, 'bahrain'));
  const afterRow = after.daily.find(e => e.date === '2026-03-24');
  assert.deepStrictEqual(afterRow, beforeRow, 'hand-checked row must not change');
  assert.deepStrictEqual(after.cumulative, before.cumulative, 'cumulative must not change when no row changed');
});

test('impossible entry dates (2031-01-01, 2026-02-30, 2026-02-26) are rejected', async () => {
  const run = makeRun();
  freshCaches(run);
  writeCache(run, 'uae', { tweets: [tweet(1, 'uae tweet')] });

  const entries = [
    { date: '2031-01-01', reportingType: 'intercepted', ballisticIntercepted: 5, total: 5, source: 'https://x.com/a/status/1' },
    { date: '2026-02-30', reportingType: 'intercepted', ballisticIntercepted: 5, total: 5, source: 'https://x.com/a/status/2' },
    { date: '2026-02-26', reportingType: 'intercepted', ballisticIntercepted: 5, total: 5, source: 'https://x.com/a/status/3' },
  ];
  const r = await runParser(baseEnv(run, { GROQ_STUB_ENTRIES: JSON.stringify(entries) }));

  assert.strictEqual(r.code, 0, `rejected entries are not failures; stderr was: ${r.stderr}`);
  assert.strictEqual((r.stdout.match(/Rejected entry with invalid date/g) || []).length, 3);
  const uae = parseLogEntries(run).find(e => e.country === 'uae');
  assert.strictEqual(uae.status, 'skipped');
  assert.strictEqual(uae.reason, 'no extractable data');
  assert.ok(!existsSync(dataPath(run, 'uae')), 'nothing to merge — the data file is not even written');
});

test('Bahrain cumulative: +5 intercepted ballistic missiles moves ballisticIntercepted 153 → 158 only', async () => {
  const run = makeRun();
  freshCaches(run);
  writeCache(run, 'bahrain', { tweets: [tweet(1, 'bahrain tweet')] });
  copyFileSync(bahrainFixture, dataPath(run, 'bahrain'));

  const entries = [
    { date: TODAY, reportingType: 'intercepted', ballisticIntercepted: 5, total: 5, source: 'https://x.com/BDF_Bahrain/status/1000' },
  ];
  const r = await runParser(baseEnv(run, { GROQ_STUB_ENTRIES: JSON.stringify(entries) }));

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const cum = readJson(dataPath(run, 'bahrain')).cumulative;
  assert.strictEqual(cum.ballisticIntercepted, 158);
  assert.strictEqual(cum.ballisticDetected, 153);
  assert.strictEqual(cum.dronesDetected, 301);
  assert.strictEqual(cum.totalStrikes, 454);
});

test('processing the same tweets twice changes nothing except lastUpdated', async () => {
  const run = makeRun();
  freshCaches(run);
  writeCache(run, 'uae', { tweets: [tweet(1, 'uae tweet')] });

  const entries = [
    { date: TODAY, reportingType: 'intercepted', dronesIntercepted: 3, total: 3, source: 'https://x.com/a/status/1' },
  ];
  const env = baseEnv(run, { GROQ_STUB_ENTRIES: JSON.stringify(entries) });

  let r = await runParser(env);
  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const stripLastUpdated = () => {
    const d = readJson(dataPath(run, 'uae'));
    delete d.lastUpdated;
    return d;
  };
  const afterFirst = stripLastUpdated();

  r = await runParser(env);
  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  assert.deepStrictEqual(stripLastUpdated(), afterFirst, 'second run must not change any numbers');
});

test('entry whose total exceeds its own counts does not revise a larger published row', async () => {
  const run = makeRun();
  freshCaches(run);
  writeCache(run, 'uae', { tweets: [tweet(1, 'uae tweet')] });
  const before = {
    daily: [{ date: TODAY, label: 'today', reportingType: 'engaged', dronesEngaged: 7, total: 7, source: 'https://x.com/a/status/0' }],
    cumulative: { dronesEngaged: 7, drones: 7 },
    lastUpdated: new Date().toISOString(),
  };
  writeFileSync(dataPath(run, 'uae'), JSON.stringify(before));

  // The model sums engaged + intercepted into total; calculateTotal counts
  // only the reporting type, so the comparison must not trust entry.total
  const entries = [
    { date: TODAY, reportingType: 'engaged', dronesEngaged: 5, dronesIntercepted: 4, total: 9, source: 'https://x.com/a/status/1' },
  ];
  const r = await runParser(baseEnv(run, { GROQ_STUB_ENTRIES: JSON.stringify(entries) }));

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const after = readJson(dataPath(run, 'uae'));
  const row = after.daily.find(e => e.date === TODAY);
  assert.strictEqual(row.total, 7, 'published row must keep its total');
  assert.strictEqual(row.dronesEngaged, 7, 'published count must not be lowered');
  assert.ok(!('dronesIntercepted' in row), 'published row gains no fields from the entry');
  assert.ok(!('revised' in row), 'row must not be marked revised');
  assert.deepStrictEqual(after.cumulative, before.cumulative, 'cumulative must not change when no row changed');
});

test('entry whose total exceeds its own counts is idempotent across runs', async () => {
  const run = makeRun();
  freshCaches(run);
  writeCache(run, 'uae', { tweets: [tweet(1, 'uae tweet')] });

  const entries = [
    { date: TODAY, reportingType: 'engaged', dronesEngaged: 5, dronesIntercepted: 4, total: 9, source: 'https://x.com/a/status/1' },
  ];
  const env = baseEnv(run, { GROQ_STUB_ENTRIES: JSON.stringify(entries) });

  let r = await runParser(env);
  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const stripLastUpdated = () => {
    const d = readJson(dataPath(run, 'uae'));
    delete d.lastUpdated;
    return d;
  };
  const afterFirst = stripLastUpdated();
  assert.strictEqual(afterFirst.daily[0].total, 5, 'stored total comes from the counts, not entry.total');

  r = await runParser(env);
  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  assert.deepStrictEqual(stripLastUpdated(), afterFirst, 'second run must not change any numbers');
  assert.ok(!('revised' in readJson(dataPath(run, 'uae')).daily[0]), 're-read tweet must not mark the row revised');
});

test('a revision keeps killed/injured and other non-weapon fields', async () => {
  const run = makeRun();
  freshCaches(run);
  writeCache(run, 'uae', { tweets: [tweet(1, 'uae tweet')] });
  writeFileSync(dataPath(run, 'uae'), JSON.stringify({
    daily: [{ date: TODAY, label: 'today', reportingType: 'intercepted', dronesIntercepted: 2, killed: 2, injured: 3, total: 2, source: 'https://x.com/a/status/0' }],
    cumulative: { dronesIntercepted: 2, killed: 2, injured: 3 },
    lastUpdated: new Date().toISOString(),
  }));

  const entries = [
    { date: TODAY, reportingType: 'intercepted', dronesIntercepted: 9, total: 9, source: 'https://x.com/a/status/1' },
  ];
  const r = await runParser(baseEnv(run, { GROQ_STUB_ENTRIES: JSON.stringify(entries) }));

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const after = readJson(dataPath(run, 'uae'));
  const row = after.daily.find(e => e.date === TODAY);
  assert.strictEqual(row.dronesIntercepted, 9, 'weapon count is replaced');
  assert.strictEqual(row.total, 9, 'total is replaced');
  assert.strictEqual(row.killed, 2, 'killed must survive a revision');
  assert.strictEqual(row.injured, 3, 'injured must survive a revision');
  assert.strictEqual(after.cumulative.killed, 2, 'cumulative killed must not drop to 0');
  assert.strictEqual(after.cumulative.injured, 3, 'cumulative injured must not drop to 0');
  assert.strictEqual(after.cumulative.dronesIntercepted, 9, 'cumulative follows the weapon revision');
});

test('a hand-checked row sourced from a lookalike host (vox.com) is never revised', async () => {
  const run = makeRun();
  freshCaches(run);
  writeCache(run, 'uae', { tweets: [tweet(1, 'uae tweet')] });
  const before = {
    daily: [{ date: TODAY, label: 'today', reportingType: 'intercepted', dronesIntercepted: 2, total: 2, source: 'https://vox.com/article/1' }],
    cumulative: { dronesIntercepted: 2 },
    lastUpdated: new Date().toISOString(),
  };
  writeFileSync(dataPath(run, 'uae'), JSON.stringify(before));

  // 'vox.com' contains the substring 'x.com' — the old source.includes check
  // treated this row as parser-written and would have revised it
  const entries = [
    { date: TODAY, reportingType: 'intercepted', dronesIntercepted: 9, total: 9, source: 'https://x.com/a/status/1' },
  ];
  const r = await runParser(baseEnv(run, { GROQ_STUB_ENTRIES: JSON.stringify(entries) }));

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const after = readJson(dataPath(run, 'uae'));
  assert.deepStrictEqual(after.daily[0], before.daily[0], 'lookalike-host row must not change');
  assert.deepStrictEqual(after.cumulative, before.cumulative, 'cumulative must not change');
});

test('data files land in ATTACK_DATA_DIR and the log in PARSE_LOG', async () => {
  const run = makeRun();
  freshCaches(run);
  writeCache(run, 'qatar', { tweets: [tweet(1, 'qatar tweet')] });

  const entries = [
    { date: TODAY, reportingType: 'engaged', dronesEngaged: 4, total: 4, source: 'https://x.com/a/status/1' },
  ];
  const r = await runParser(baseEnv(run, { GROQ_STUB_ENTRIES: JSON.stringify(entries) }));

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  assert.ok(existsSync(dataPath(run, 'qatar')), 'data file written to the data dir');
  assert.ok(existsSync(run.parseLog), 'processing log written to PARSE_LOG');
  const qat = readJson(dataPath(run, 'qatar'));
  assert.strictEqual(qat.daily[0].dronesEngaged, 4);
  assert.strictEqual(qat.cumulative.dronesEngaged, 4);
  assert.strictEqual(qat.cumulative.drones, 4, 'drones aggregate = dronesDetected(0, unchanged) + dronesEngaged');
});
