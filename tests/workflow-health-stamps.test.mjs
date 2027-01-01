/**
 * Structural tests for the five scheduled data workflows (CHO-1782).
 *
 * Parses the workflow files with a small line-based parser (the repo has no
 * YAML dependency) and checks:
 *   - every step that keeps going on error (continue-on-error) has an id, so
 *     the final failure step can inspect its outcome;
 *   - every write-health.py call passes --status;
 *   - the "Fail workflow on fetch failure" step is the last step of each
 *     workflow (after commit and deploy);
 *   - the Playwright workflow is pinned to ubuntu-24.04.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const workflowsDir = join(__dirname, '..', '.github', 'workflows');

const WORKFLOWS = [
  'update-market.yml',
  'update-bonds.yml',
  'update-data.yml',
  'log-flights.yml',
  'log-flights-playwright.yml',
];

/** Minimal parser for the workflow subset: jobs → steps with id/name/run. */
function parseWorkflow(text) {
  const jobs = [];
  let section = null;
  let job = null;
  let step = null;
  let inRun = false;

  const flushStep = () => {
    if (job && step) { job.steps.push(step); step = null; }
  };

  for (const line of text.split('\n')) {
    if (/^jobs:\s*$/.test(line)) { section = 'jobs'; continue; }
    if (section !== 'jobs') continue;

    const jobMatch = line.match(/^ {2}([A-Za-z0-9_-]+):\s*$/);
    if (jobMatch) {
      flushStep();
      job = { name: jobMatch[1], runsOn: null, steps: [] };
      jobs.push(job);
      inRun = false;
      continue;
    }
    if (!job) continue;

    const runsOnMatch = line.match(/^ {4}runs-on:\s*(.+)$/);
    if (runsOnMatch) { job.runsOn = runsOnMatch[1].trim().replace(/\s+#.*$/, ''); continue; }
    if (/^ {4}steps:\s*$/.test(line)) continue;

    const stepStart = line.match(/^ {6}- (?:(name|uses|run):\s*)?(.*)$/);
    if (stepStart) {
      flushStep();
      step = { name: undefined, id: undefined, continueOnError: false, runLines: [] };
      inRun = false;
      const [, key, value] = stepStart;
      if (key === 'name') step.name = value.trim();
      if (key === 'run') step.runLines.push(value.trim());
      continue;
    }
    if (!step) continue;

    const prop = line.match(/^ {8}([a-zA-Z-]+):\s*(.*)$/);
    if (prop) {
      inRun = false;
      const [, key, value] = prop;
      if (key === 'name') step.name = value.trim();
      else if (key === 'id') step.id = value.trim();
      else if (key === 'continue-on-error') step.continueOnError = value.trim() === 'true';
      else if (key === 'run') {
        if (/^\|/.test(value.trim())) inRun = true;
        else step.runLines.push(value.trim());
      }
      continue;
    }

    if (inRun && /^ {10}\S/.test(line)) {
      step.runLines.push(line.slice(10));
      continue;
    }
    inRun = false;
  }
  flushStep();
  return jobs;
}

function load(name) {
  const jobs = parseWorkflow(readFileSync(join(workflowsDir, name), 'utf8'));
  assert.ok(jobs.length > 0, `${name}: no jobs parsed`);
  return jobs;
}

for (const file of WORKFLOWS) {
  test(`${file}: steps with continue-on-error have an id`, () => {
    for (const job of load(file)) {
      for (const step of job.steps) {
        if (step.continueOnError) {
          assert.ok(step.id, `${file}: step "${step.name}" has continue-on-error but no id`);
        }
      }
    }
  });

  test(`${file}: every write-health.py call passes --status`, () => {
    for (const job of load(file)) {
      for (const step of job.steps) {
        for (const line of step.runLines) {
          if (line.includes('write-health.py')) {
            assert.ok(
              line.includes('--status'),
              `${file}: write-health.py call without --status in step "${step.name}":\n  ${line}`
            );
          }
        }
      }
    }
  });

  test(`${file}: the failure step is the last step of every job`, () => {
    for (const job of load(file)) {
      const last = job.steps[job.steps.length - 1];
      assert.ok(last, `${file}: job ${job.name} has no steps`);
      assert.strictEqual(
        last.name,
        'Fail workflow on fetch failure',
        `${file}: last step of job ${job.name} is "${last.name}"`
      );
    }
  });
}

test('log-flights-playwright.yml: runner pinned to ubuntu-24.04', () => {
  const jobs = load('log-flights-playwright.yml');
  assert.strictEqual(jobs[0].runsOn, 'ubuntu-24.04', `runs-on was "${jobs[0].runsOn}"`);
});

test('update-market.yml: AIS failure warning prints in the health stamps step, not gated on steps.ais.outcome', () => {
  const jobs = load('update-market.yml');
  const steps = jobs[0].steps;
  const health = steps.find(s => s.name === 'Write health timestamps');
  assert.ok(health, 'update-market.yml: missing "Write health timestamps" step');
  assert.ok(
    health.runLines.some(l => l.includes('::warning::AIS ship count failed')),
    'update-market.yml: "Write health stamps" must print the AIS ::warning::'
  );
  const failStep = steps[steps.length - 1];
  assert.ok(
    !failStep.runLines.some(l => l.includes('steps.ais.outcome')),
    'update-market.yml: final step must not gate on steps.ais.outcome — the AIS step exits 0 even when the count fails'
  );
});

test('update-data.yml: fetch step ids referenced by the health stamps exist', () => {
  const jobs = load('update-data.yml');
  const ids = new Set(jobs[0].steps.map(s => s.id).filter(Boolean));
  for (const needed of ['parse', 'correct', 'mct-official']) {
    assert.ok(ids.has(needed), `update-data.yml: missing step id "${needed}"`);
  }
});

test('log-flights-playwright.yml: verify_* stamps reference the five scraper ids', () => {
  const jobs = load('log-flights-playwright.yml');
  const ids = new Set(jobs[0].steps.map(s => s.id).filter(Boolean));
  for (const needed of ['auh', 'dwc', 'mct', 'ruh', 'tlv']) {
    assert.ok(ids.has(needed), `log-flights-playwright.yml: missing scraper id "${needed}"`);
  }
});
