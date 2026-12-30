/**
 * Structural checks for .github/workflows/update-data.yml:
 *  - the parse step has `id: parse` (plus the model env and a timeout)
 *  - the four attack health stamps appear only in the step gated on
 *    steps.parse.outcome == 'success'
 *  - the failure step is the last step and exits 1
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const yml = readFileSync(join(repoRoot, '.github', 'workflows', 'update-data.yml'), 'utf8');

const ATTACK_STAMPS = ['uae_attacks', 'bahrain_attacks', 'kuwait_attacks', 'iran_data'];

// Step bodies, split on the "- name:" markers at the job's step indentation
const steps = yml.split('\n      - name: ').slice(1);

test('parse step has id: parse, GROQ_MODEL env and a 30-minute timeout', () => {
  const parseStep = steps.find(s => s.startsWith('Parse attack data from tweets'));
  assert.ok(parseStep, 'parse step exists');
  assert.match(parseStep, /^\s*id: parse$/m);
  assert.match(parseStep, /GROQ_MODEL: \$\{\{ vars\.GROQ_MODEL \|\| 'openai\/gpt-oss-120b' \}\}/);
  assert.match(parseStep, /^\s*timeout-minutes: 30$/m);
  assert.match(parseStep, /continue-on-error: true/);
});

test('attack stamps appear only in the step gated on parse success', () => {
  const stampSteps = steps.filter(s => ATTACK_STAMPS.some(stamp => s.includes(stamp)));
  assert.strictEqual(stampSteps.length, 1, `attack stamps must live in exactly one step, found ${stampSteps.length}`);
  const block = stampSteps[0];
  assert.match(block, /^\s*if: steps\.parse\.outcome == 'success'$/m, 'stamps require a successful parse');
  for (const stamp of ATTACK_STAMPS) {
    assert.ok(block.includes(`write-health.py ${stamp} `), `${stamp} stamped in the gated step`);
  }
  // the flight health step must not carry attack stamps
  const flightStep = steps.find(s => s.startsWith('Write health timestamps'));
  assert.ok(flightStep);
  for (const stamp of ATTACK_STAMPS) assert.ok(!flightStep.includes(stamp));
});

test('failure step is the last step and fails the workflow', () => {
  const last = steps[steps.length - 1];
  assert.match(last, /^\s*if: steps\.parse\.outcome == 'failure'$/m);
  assert.match(last, /exit 1/);
});
