/**
 * Tests for the deploy wiring of data-committing workflows.
 *
 * Workflows that commit data with the default GITHUB_TOKEN do not start
 * on:push workflows, so each of them must dispatch deploy-pages.yml
 * itself after a successful push. This test finds every workflow that
 * commits (today: update-data, update-market, update-bonds, log-flights,
 * log-flights-playwright) so future ones are covered too.
 *
 * No YAML parser is available — the workflows are read as text and split
 * into steps, like tests/update-data-workflow.test.mjs does.
 * Run: node --test tests/workflows.test.js
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const workflowsDir = join(__dirname, '..', '.github', 'workflows');

function readWorkflow(name) {
  return readFileSync(join(workflowsDir, name), 'utf8');
}

const workflowNames = readdirSync(workflowsDir).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'));
const workflows = workflowNames.map((name) => ({ name, text: readWorkflow(name) }));

// Every workflow that commits data back to the repo.
const committing = workflows.filter(
  (w) => w.text.includes('git push') || w.text.includes('git-auto-commit-action')
);

/**
 * Split a workflow into its job steps. Step entries are list items at the
 * step indentation level (6 spaces in every workflow here); their bodies
 * run until the next step entry. Works for `- name:`, `- uses:` and
 * `- run:` entries.
 */
function splitSteps(text) {
  const steps = [];
  for (const line of text.split('\n')) {
    if (/^ {6}- /.test(line)) {
      steps.push(line);
    } else if (steps.length > 0) {
      steps[steps.length - 1] += '\n' + line;
    }
  }
  return steps;
}

function stepIfCondition(step) {
  const match = step.match(/^ {8}if:\s*(.+)$/m);
  return match ? match[1] : null;
}

describe('workflows that commit data', () => {
  it('finds at least the five workflows known today, including update-data.yml', () => {
    const names = committing.map((w) => w.name);
    for (const expected of [
      'update-data.yml',
      'update-market.yml',
      'update-bonds.yml',
      'log-flights.yml',
      'log-flights-playwright.yml',
    ]) {
      assert.ok(names.includes(expected), `expected ${expected} to be detected as a committing workflow`);
    }
    assert.ok(committing.length >= 5, `expected at least 5 committing workflows, found ${committing.length}`);
  });

  for (const { name, text } of committing) {
    describe(name, () => {
      it('has contents: write and actions: write permissions', () => {
        assert.match(text, /^[ ]*contents:[ ]*write/m, `${name} lacks contents: write`);
        assert.match(text, /^[ ]*actions:[ ]*write/m, `${name} lacks actions: write`);
      });

      it('has a deploy step after the commit step, conditional on the commit output', () => {
        const steps = splitSteps(text);
        const commitIdx = steps.findIndex((s) => s.includes('git push') || s.includes('git-auto-commit-action'));
        assert.notEqual(commitIdx, -1, `${name}: commit step not found`);

        const idMatch = steps[commitIdx].match(/^ {8}id:[ ]*(\S+)/m);
        assert.ok(idMatch, `${name}: commit step has no id, the deploy step cannot reference its output`);
        const id = idMatch[1];

        const deployIdx = steps.findIndex((s, i) => i > commitIdx && s.includes('deploy-pages.yml'));
        assert.notEqual(deployIdx, -1, `${name}: no step after the commit step starts deploy-pages.yml`);

        const condition = stepIfCondition(steps[deployIdx]);
        assert.ok(condition, `${name}: deploy step has no if condition`);
        assert.ok(
          condition.includes(`steps.${id}.outputs`),
          `${name}: deploy condition "${condition}" does not depend on steps.${id}.outputs`
        );
      });
    });
  }

  it('log-flights-playwright.yml deploy condition keeps always() (commit step runs if: always())', () => {
    const steps = splitSteps(readWorkflow('log-flights-playwright.yml'));
    const deploy = steps.find((s) => s.includes('deploy-pages.yml'));
    assert.ok(deploy, 'deploy step not found in log-flights-playwright.yml');
    const condition = stepIfCondition(deploy);
    assert.ok(condition && condition.includes('always()'), `deploy condition is "${condition}"`);
  });

  it('no workflow uses "git pull --rebase && git push" on one line', () => {
    // With bash -e a failed pull would be masked by the && chain and the
    // step could report success without having pushed anything.
    for (const { name, text } of workflows) {
      assert.ok(!text.includes('git pull --rebase && git push'), `${name} still uses the one-line pull+push`);
    }
  });
});

describe('deploy-pages.yml', () => {
  const text = readWorkflow('deploy-pages.yml');

  it('can be dispatched manually', () => {
    assert.match(text, /^ {2}workflow_dispatch:/m);
  });

  it('has the pages concurrency group with cancel-in-progress', () => {
    assert.match(text, /^ {2}group:[ ]*pages/m);
    assert.match(text, /^ {2}cancel-in-progress:[ ]*true/m);
  });
});
