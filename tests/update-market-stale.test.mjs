/**
 * Behaviour tests for scripts/update-market.py stale carry-over.
 *
 * Runs a copy of the script in a temporary directory (it uses relative
 * paths) with public/ and scripts/. A fake `requests` module on PYTHONPATH
 * (tests/helpers/requests.py) stubs all network access — including
 * urllib.request.urlopen for the cbonds.com fallback and time.sleep — and
 * logs every requested URL so tests can assert which endpoints were hit.
 * No network access, no changes to tracked files.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const helpersDir = join(__dirname, 'helpers');

const EIGHT_SYMBOLS = ['BZ=F', 'CL=F', 'NG=F', '2222.SR', 'FRO', 'STNG', 'RTX', 'LMT'];
const HOURLY = new Set(['BZ=F', 'CL=F']);
const quoteKey = (sym) => `${sym}|1d`;
const histKey = (sym) => `${sym}|${HOURLY.has(sym) ? '1mo' : '30d'}`;

function allFailConfig() {
  return Object.fromEntries(
    EIGHT_SYMBOLS.flatMap((sym) => [[quoteKey(sym), { fail: true }], [histKey(sym), { fail: true }]])
  );
}

function fixtureData() {
  const quotes = {
    'BZ=F': { symbol: 'BZ=F', name: 'Brent Crude (EU)', price: 70.12, change: 0.5, changePercent: 0.72, previousClose: 69.62 },
    'CL=F': { symbol: 'CL=F', name: 'WTI Crude (US)', price: 66.4, change: -0.3, changePercent: -0.45, previousClose: 66.7 },
    'NG=F': { symbol: 'NG=F', name: 'Natural Gas', price: 3.4, change: 0.1, changePercent: 3.03, previousClose: 3.3 },
    '2222.SR': { symbol: '2222.SR', name: 'Saudi Aramco', price: 26.5, change: 0.2, changePercent: 0.76, previousClose: 26.3 },
    'FRO': { symbol: 'FRO', name: 'Frontline', price: 24.8, change: -0.4, changePercent: -1.59, previousClose: 25.2 },
    'STNG': { symbol: 'STNG', name: 'Scorpio Tankers', price: 58.1, change: 0.6, changePercent: 1.05, previousClose: 57.5 },
    'RTX': { symbol: 'RTX', name: 'RTX Corp', price: 128.4, change: 1.2, changePercent: 0.94, previousClose: 127.2 },
    'LMT': { symbol: 'LMT', name: 'Lockheed Martin', price: 452.3, change: -2.1, changePercent: -0.46, previousClose: 454.4 },
    'DUBAI': { symbol: 'DUBAI', name: 'Dubai Crude', price: 71.8, change: 0.7, changePercent: 0.98, previousClose: 71.1, note: 'Dubai crude — Yahoo Finance (DCB=F)', source: 'Yahoo Finance (DCB=F)' },
    'OMAN': { symbol: 'OMAN', name: 'Oman Crude', price: 72.9, change: 0.4, changePercent: 0.55, previousClose: 72.5, note: 'DME Oman — Yahoo Finance (OQD=F) (2026-12-28)', source: 'Yahoo Finance (OQD=F)' },
  };
  const history = {};
  for (const sym of [...EIGHT_SYMBOLS, 'DUBAI', 'OMAN']) {
    history[sym] = [
      { date: '2026-11-01', close: 10 },
      { date: '2026-11-02', close: 11 },
      { date: '2026-11-03', close: 12 },
    ];
  }
  return { updated: '2026-12-29T00:00:00Z', quotes, history, gulf: { ships: null, tankers: null, sampled_at: null } };
}

function makeRunDir() {
  const dir = mkdtempSync(join(tmpdir(), 'update-market-test-'));
  mkdirSync(join(dir, 'public'), { recursive: true });
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  for (const f of ['update-market.py', 'market_history.py', 'write-health.py']) {
    copyFileSync(join(repoRoot, 'scripts', f), join(dir, 'scripts', f));
  }
  return {
    dir,
    marketFile: join(dir, 'public', 'data-market.json'),
    tmpFile: join(dir, 'public', 'data-market.json.tmp'),
    requestLog: join(dir, 'requests.log'),
    configFile: join(dir, 'fake-config.json'),
  };
}

function writeFixture(run) {
  writeFileSync(run.marketFile, JSON.stringify(fixtureData(), null, 2));
}

function runUpdate(run, { config = {}, cbondsFail = false } = {}) {
  writeFileSync(run.configFile, JSON.stringify(config));
  writeFileSync(run.requestLog, '');
  const env = {
    PATH: process.env.PATH,
    PYTHONPATH: helpersDir,
    FAKE_YF_CONFIG: run.configFile,
    FAKE_YF_REQUEST_LOG: run.requestLog,
  };
  if (cbondsFail) env.FAKE_CBONDS_FAIL = '1';
  return new Promise((resolve) => {
    execFile('python3', ['scripts/update-market.py'], { env, cwd: run.dir }, (err, stdout, stderr) =>
      resolve({ code: err ? err.code : 0, stdout, stderr })
    );
  });
}

function runPy(args, env = {}) {
  return new Promise((resolve) => {
    execFile('python3', args, { env: { PATH: process.env.PATH, ...env } }, (err, stdout, stderr) =>
      resolve({ code: err ? err.code : 0, stdout, stderr })
    );
  });
}

const readJson = (run) => JSON.parse(readFileSync(run.marketFile, 'utf8'));
const readRequests = (run) => readFileSync(run.requestLog, 'utf8').split('\n').filter(Boolean);

test('all eight SYMBOLS fail: exit 1, file byte-identical, Dubai/Oman never requested', async () => {
  const run = makeRunDir();
  writeFixture(run);
  const before = readFileSync(run.marketFile);

  const r = await runUpdate(run, { config: allFailConfig(), cbondsFail: true });

  assert.strictEqual(r.code, 1);
  assert.ok(r.stderr.includes('all Yahoo Finance symbol fetches failed'), `stderr was: ${r.stderr}`);
  assert.ok(readFileSync(run.marketFile).equals(before), 'data-market.json must be untouched');
  assert.ok(!existsSync(run.tmpFile), 'no temporary file may remain');
  const urls = readRequests(run);
  assert.ok(!urls.some((u) => u.includes('DCB=F')), `Dubai must not be requested, got:\n${urls.join('\n')}`);
  assert.ok(!urls.some((u) => u.includes('OQD=F')), `Oman must not be requested, got:\n${urls.join('\n')}`);
  assert.ok(!urls.some((u) => u.includes('cbonds')), `cbonds must not be requested, got:\n${urls.join('\n')}`);
  assert.ok(!existsSync(join(run.dir, 'public', 'health')), 'no health stamps may be written');
});

test('existing file with invalid JSON: exit 1 before any request, file untouched', async () => {
  const run = makeRunDir();
  writeFileSync(run.marketFile, '{ not valid json');
  const before = readFileSync(run.marketFile);

  const r = await runUpdate(run, { config: allFailConfig() });

  assert.strictEqual(r.code, 1);
  assert.ok(r.stderr.includes('cannot read existing'), `stderr was: ${r.stderr}`);
  assert.ok(readFileSync(run.marketFile).equals(before), 'data-market.json must be untouched');
  assert.deepStrictEqual(readRequests(run), [], 'no request may be made');
});

test('existing file that is not a JSON object: exit 1 before any request', async () => {
  const run = makeRunDir();
  writeFileSync(run.marketFile, '[1, 2, 3]');

  const r = await runUpdate(run);

  assert.strictEqual(r.code, 1);
  assert.ok(r.stderr.includes('not a JSON object'), `stderr was: ${r.stderr}`);
  assert.deepStrictEqual(readRequests(run), [], 'no request may be made');
});

test('only BZ=F fails: old quote kept with stale, others refreshed without stale', async () => {
  const run = makeRunDir();
  writeFixture(run);

  const r = await runUpdate(run, {
    config: { [quoteKey('BZ=F')]: { fail: true }, [histKey('BZ=F')]: { fail: true } },
  });

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const out = readJson(run);

  const brent = out.quotes['BZ=F'];
  assert.strictEqual(brent.price, 70.12, 'last known Brent price must be kept');
  assert.strictEqual(brent.change, 0.5);
  assert.strictEqual(brent.previousClose, 69.62);
  assert.strictEqual(brent.stale, true);

  assert.deepStrictEqual(out.history['BZ=F'], fixtureData().history['BZ=F'], 'Brent history must be unchanged');
  assert.ok(
    !readRequests(run).some((u) => u.includes('BZ=F') && u.includes('range=1mo')),
    'history request must be skipped when the quote fails'
  );

  for (const sym of ['CL=F', 'NG=F', '2222.SR', 'FRO', 'STNG', 'RTX', 'LMT', 'DUBAI', 'OMAN']) {
    assert.ok(!('stale' in out.quotes[sym]), `${sym} must not be stale`);
  }
  assert.notStrictEqual(out.quotes['CL=F'].price, 66.4, 'WTI must be refreshed');
  assert.notStrictEqual(out.quotes['DUBAI'].price, 71.8, 'Dubai must be refreshed');
  assert.notStrictEqual(out.quotes['OMAN'].price, 72.9, 'Oman must be refreshed');
  assert.ok(out.history['CL=F'].length > fixtureData().history['CL=F'].length, 'WTI history must merge new points');

  assert.ok(!existsSync(join(run.dir, 'public', 'health', 'brent.json')), 'unfetched symbol gets no health stamp');
  assert.ok(existsSync(join(run.dir, 'public', 'health', 'wti.json')), 'fetched symbol gets a health stamp');
});

test('a second run where BZ=F works again drops stale', async () => {
  const run = makeRunDir();
  writeFixture(run);
  const failBrent = { [quoteKey('BZ=F')]: { fail: true }, [histKey('BZ=F')]: { fail: true } };

  const r1 = await runUpdate(run, { config: failBrent });
  assert.strictEqual(r1.code, 0);
  assert.strictEqual(readJson(run).quotes['BZ=F'].stale, true);

  const r2 = await runUpdate(run, { config: {} });
  assert.strictEqual(r2.code, 0, `stderr was: ${r2.stderr}`);
  const out = readJson(run);
  assert.ok(!('stale' in out.quotes['BZ=F']), 'stale must disappear after a successful fetch');
  assert.notStrictEqual(out.quotes['BZ=F'].price, 70.12, 'Brent must be refreshed');
});

test('a second failing run keeps stale', async () => {
  const run = makeRunDir();
  writeFixture(run);
  const failBrent = { [quoteKey('BZ=F')]: { fail: true }, [histKey('BZ=F')]: { fail: true } };

  for (let i = 0; i < 2; i++) {
    const r = await runUpdate(run, { config: failBrent });
    assert.strictEqual(r.code, 0, `run ${i + 1} failed: ${r.stderr}`);
    const brent = readJson(run).quotes['BZ=F'];
    assert.strictEqual(brent.stale, true, `stale must survive run ${i + 1}`);
    assert.strictEqual(brent.price, 70.12);
  }
});

test('BZ=F quote works but its history fails: new quote without stale, old history kept', async () => {
  const run = makeRunDir();
  writeFixture(run);

  const r = await runUpdate(run, { config: { [histKey('BZ=F')]: { fail: true } } });

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  assert.ok(r.stderr.includes('failed to fetch BZ=F history'), `stderr was: ${r.stderr}`);
  const out = readJson(run);
  assert.ok(!('stale' in out.quotes['BZ=F']), 'a fresh quote must not be stale');
  assert.notStrictEqual(out.quotes['BZ=F'].price, 70.12, 'Brent must show the new price');
  assert.deepStrictEqual(out.history['BZ=F'], fixtureData().history['BZ=F'], 'old history must be kept');
  assert.ok(readRequests(run).some((u) => u.includes('BZ=F') && u.includes('range=1mo')));
});

test('BZ=F answers without regularMarketPrice: treated as failed, no $0.00 written', async () => {
  const run = makeRunDir();
  writeFixture(run);

  const r = await runUpdate(run, { config: { [quoteKey('BZ=F')]: { no_price: true } } });

  assert.strictEqual(r.code, 0);
  const brent = readJson(run).quotes['BZ=F'];
  assert.strictEqual(brent.stale, true);
  assert.strictEqual(brent.price, 70.12, 'last known price must be kept, not 0');
});

test('BZ=F answers with a 0 price: treated as failed', async () => {
  const run = makeRunDir();
  writeFixture(run);

  const r = await runUpdate(run, { config: { [quoteKey('BZ=F')]: { zero_price: true } } });

  assert.strictEqual(r.code, 0);
  const brent = readJson(run).quotes['BZ=F'];
  assert.strictEqual(brent.stale, true);
  assert.strictEqual(brent.price, 70.12, 'last known price must be kept, not 0');
});

test('DCB=F answers with an empty price list: DUBAI quote and history kept with stale', async () => {
  const run = makeRunDir();
  writeFixture(run);

  const r = await runUpdate(run, { config: { 'DCB=F|3mo': { empty: true } } });

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  assert.ok(r.stderr.includes('Dubai fetch failed'), `stderr was: ${r.stderr}`);
  const out = readJson(run);
  const dubai = out.quotes.DUBAI;
  assert.strictEqual(dubai.stale, true);
  assert.strictEqual(dubai.price, 71.8);
  assert.deepStrictEqual(out.history.DUBAI, fixtureData().history.DUBAI, 'Dubai history must be unchanged');
  assert.ok(!('stale' in out.quotes.OMAN), 'Oman must still be refreshed');
});

test('DCB=F fails outright: DUBAI quote and history kept with stale', async () => {
  const run = makeRunDir();
  writeFixture(run);

  const r = await runUpdate(run, { config: { 'DCB=F|3mo': { fail: true } } });

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const out = readJson(run);
  assert.strictEqual(out.quotes.DUBAI.stale, true);
  assert.strictEqual(out.quotes.DUBAI.price, 71.8);
  assert.deepStrictEqual(out.history.DUBAI, fixtureData().history.DUBAI);
});

test('Oman: Yahoo and cbonds both fail: OMAN kept with stale', async () => {
  const run = makeRunDir();
  writeFixture(run);

  const r = await runUpdate(run, { config: { 'OQD=F|3mo': { fail: true } }, cbondsFail: true });

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  assert.ok(r.stderr.includes('Oman cbonds.com fallback failed'), `stderr was: ${r.stderr}`);
  assert.ok(readRequests(run).some((u) => u.includes('cbonds')), 'cbonds must be attempted');
  const out = readJson(run);
  const oman = out.quotes.OMAN;
  assert.strictEqual(oman.stale, true);
  assert.strictEqual(oman.price, 72.9);
  assert.deepStrictEqual(out.history.OMAN, fixtureData().history.OMAN, 'Oman history must be unchanged');
});

test('Oman: Yahoo fails, cbonds works: fresh cbonds quote without stale', async () => {
  const run = makeRunDir();
  writeFixture(run);

  const r = await runUpdate(run, { config: { 'OQD=F|3mo': { fail: true } } });

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const out = readJson(run);
  const oman = out.quotes.OMAN;
  assert.ok(!('stale' in oman), 'cbonds success is a success');
  assert.strictEqual(oman.price, 82.34, 'cbonds actual_value');
  assert.strictEqual(oman.source, 'cbonds.com/indexes/189217');
  assert.strictEqual(oman.previousClose, 72.9, 'previous close is the last known price');
  const dates = out.history.OMAN.map((e) => e.date);
  assert.ok(dates.includes('2026-12-30'), 'cbonds point must be merged into history');
});

test('a second run with fewer CL=F points does not shorten its history', async () => {
  const run = makeRunDir();

  const r1 = await runUpdate(run, { config: {} });
  assert.strictEqual(r1.code, 0, `stderr was: ${r1.stderr}`);
  const first = readJson(run);
  assert.strictEqual(first.history['CL=F'].length, 48, 'fresh run stores the full hourly series');

  const r2 = await runUpdate(run, { config: { [histKey('CL=F')]: { points: 5 } } });
  assert.strictEqual(r2.code, 0, `stderr was: ${r2.stderr}`);
  const second = readJson(run);
  assert.strictEqual(second.history['CL=F'].length, 48, 'history must not shrink');
  assert.ok(!('stale' in second.quotes['CL=F']));
});

test('no existing file: successful run creates it with all ten quotes, none stale', async () => {
  const run = makeRunDir();

  const r = await runUpdate(run, { config: {} });

  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
  const out = readJson(run);
  assert.strictEqual(Object.keys(out.quotes).length, 10);
  assert.strictEqual(Object.keys(out.history).length, 10);
  for (const [sym, q] of Object.entries(out.quotes)) {
    assert.ok(!('stale' in q), `${sym} must not be stale on a fully successful run`);
  }
  assert.ok(typeof out.updated === 'string' && out.updated.length > 0);
  assert.ok(!existsSync(run.tmpFile));
});

test('merge_history guard: a shorter merged result keeps the existing list', async () => {
  const py = [
    'import sys',
    `sys.path.insert(0, ${JSON.stringify(join(repoRoot, 'scripts'))})`,
    'from market_history import merge_history',
    'existing = [{"date": "2026-01-01", "close": 1}, {"date": "2026-01-01", "close": 2}, {"date": "2026-01-02", "close": 3}]',
    'kept = merge_history(existing, [{"date": "2026-01-02", "close": 9}], "TEST")',
    'assert kept == existing, kept',
    'grown = merge_history(existing, [{"date": "2026-01-03", "close": 4}], "TEST")',
    'assert [e["date"] for e in grown] == ["2026-01-01", "2026-01-02", "2026-01-03"], grown',
    'assert [e["close"] for e in grown] == [2, 3, 4], grown',
    'print("ok")',
  ].join('\n');
  const r = await runPy(['-c', py]);
  assert.strictEqual(r.code, 0, `stderr was: ${r.stderr}`);
});
