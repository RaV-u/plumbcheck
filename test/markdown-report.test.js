// Markdown reports for CI job summaries and the GitHub Action.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSuite, toMarkdown } from '../src/index.js';
import { loadExamples } from '../src/studio.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'bin', 'plumbcheck.js');

test('the Markdown report lists every case with its failure codes and diffs', async () => {
  const markdown = toMarkdown(await runSuite((await loadExamples()).regression));
  assert.match(markdown, /^### ❌ PlumbCheck · Customer support agent/);
  assert.match(markdown, /\*\*2\/6 passed\*\*/);
  assert.match(markdown, /\| ❌ \| Wrong email recipient \| 2 \| `ARGUMENT_MISMATCH` \|/);
  assert.match(markdown, /<details><summary>Failure details<\/summary>/);
  // Diffs stay verbatim inside code blocks, where @ cannot mention anyone.
  assert.match(markdown, /```text\n {2}"\/to" · Changed · expected "customer@example\.com"/);
  const passing = toMarkdown(await runSuite((await loadExamples()).safe));
  assert.match(passing, /^### ✅/);
  assert.doesNotMatch(passing, /Failure details/);
});

test('untrusted names cannot break the table, inject HTML or mention people', async () => {
  const suite = structuredClone((await loadExamples()).safe);
  suite.name = '@everyone | <img src=x onerror=alert(1)>';
  suite.cases[0].name = 'a | b\nc';
  const markdown = toMarkdown(await runSuite(suite));
  assert.doesNotMatch(markdown, /<img/);
  assert.doesNotMatch(markdown, /(^|[^​])@everyone/);
  assert.match(markdown, /a \\\| b c/);
});

test('the CLI writes report.md and appends to the GitHub job summary with --summary', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'plumbcheck-md-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const summary = join(directory, 'summary.md');
  const out = join(directory, 'out');
  const run = spawnSync(process.execPath, [cli, 'run', join(root, 'examples/customer-support/safe.json'), '--out', out, '--summary'], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: summary } });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual((await readdir(out)).sort(), ['junit.xml', 'report.html', 'report.json', 'report.md']);
  assert.match(await readFile(summary, 'utf8'), /### ✅ PlumbCheck/);
  const studio = spawnSync(process.execPath, [cli, 'studio', '--summary'], { encoding: 'utf8' });
  assert.equal(studio.status, 2);
});

test('the GitHub Action definition runs the bundled CLI and exposes outputs', async () => {
  const action = await readFile(join(root, 'action.yml'), 'utf8');
  assert.match(action, /using: composite/);
  assert.match(action, /node "\$GITHUB_ACTION_PATH\/bin\/plumbcheck\.js"/);
  for (const name of ['contract', 'agent', 'out', 'summary', 'fail-on-regression', 'passed', 'exit-code']) assert.match(action, new RegExp(`\\n  ${name}:`));
  // Inputs reach the shell through env, never by direct interpolation into the script.
  const script = action.split('run: |')[2];
  assert.doesNotMatch(script.split('- name: Upload evidence')[0], /\$\{\{\s*inputs\./);
});
