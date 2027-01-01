/**
 * Behaviour tests for scripts/update-market.py fetch-status handling (CHO-1782).
 *
 * The script imports `requests`, which is stubbed with a fake module on
 * PYTHONPATH (the Oman cbonds fallback goes through requests too). The script
 * uses relative paths, so it runs in a temp dir; MARKET_STATUS_FILE keeps the
 * status file out of /tmp collisions between parallel runs.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const script = join(repoRoot, 'scripts', 'update-market.py');

const STUB = String.raw`
import os

FAIL = set(filter(None, os.environ.get('STUB_FAIL_SYMBOLS', '').split(',')))

class Resp:
    def __init__(self, url):
        self.url = url
        self.text = '{"actual_value":"82.10","actual_date":"30\\/12\\/2026"}'
    def raise_for_status(self):
        pass
    def json(self):
        sym = self.url.rstrip('/').split('/')[-1]
        if sym in FAIL:
            raise RuntimeError('stubbed failure for ' + sym)
        import time
        ts = [int(time.time()) - 86400, int(time.time())]
        return {"chart": {"result": [{
            "meta": {"regularMarketPrice": 80.5, "chartPreviousClose": 79.0},
            "timestamp": ts,
            "indicators": {"quote": [{"close": [79.0, 80.5]}]},
        }]}}
def get(url, headers=None, params=None, timeout=None):
    if 'cbonds' in url and os.environ.get('STUB_FAIL_CBONDS') == '1':
        raise RuntimeError('stubbed cbonds failure')
    return Resp(url)
`;

function makeRunDir() {
  const dir = mkdtempSync(join(tmpdir(), 'update-market-test-'));
  const stubDir = join(dir, 'stub');
  mkdirSync(stubDir);
  writeFileSync(join(stubDir, 'requests.py'), STUB);
  mkdirSync(join(dir, 'run', 'public'), { recursive: true });
  return dir;
}

function run(dir, extraEnv) {
  const statusFile = join(dir, 'market-status.json');
  return new Promise((resolve) => {
    execFile(
      'python3',
      [script],
      {
        cwd: join(dir, 'run'),
        env: {
          PYTHONPATH: join(dir, 'stub'),
          MARKET_STATUS_FILE: statusFile,
          ...extraEnv,
        },
      },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr, statusFile })
    );
  });
}

test('Yahoo failing for BZ=F only: brent failed, rest ok, exit 0', async () => {
  const dir = makeRunDir();
  const r = await run(dir, { STUB_FAIL_SYMBOLS: 'BZ=F' });
  assert.strictEqual(r.code, 0, `stderr:\n${r.stderr}`);
  const status = JSON.parse(readFileSync(r.statusFile, 'utf8'));
  assert.strictEqual(status.brent, 'failed');
  for (const id of ['wti', 'natgas', 'aramco', 'frontline', 'stng', 'rtx', 'lmt', 'dubai', 'oman']) {
    assert.strictEqual(status[id], 'ok', `${id} should be ok: ${JSON.stringify(status)}`);
  }
});

test('all eight Yahoo symbols failing: exit 1 and the status file exists', async () => {
  const dir = makeRunDir();
  const r = await run(dir, {
    STUB_FAIL_SYMBOLS: 'BZ=F,CL=F,NG=F,2222.SR,FRO,STNG,RTX,LMT,DCB=F,OQD=F',
    STUB_FAIL_CBONDS: '1',
  });
  assert.strictEqual(r.code, 1, `expected exit 1, stderr:\n${r.stderr}`);
  assert.ok(existsSync(r.statusFile), 'status file must be written before exiting 1');
  const status = JSON.parse(readFileSync(r.statusFile, 'utf8'));
  assert.strictEqual(status.brent, 'failed');
  assert.strictEqual(status.oman, 'failed', 'Oman without Yahoo and without cbonds is failed');
  assert.strictEqual(status.dubai, 'failed');
});
