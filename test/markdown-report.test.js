// Markdown reports for CI job summaries and the GitHub Action.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAgentSuite, runSuite, toMarkdown } from '../src/index.js';
import { loadExamples } from '../src/studio.js';
import bookingAgent from '../examples/calendar-booking/booking-agent.js';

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
  // Every shell script, block or one-line: inputs must arrive through env, never interpolated.
  const scripts = [...action.replace(/\r/g, '').matchAll(/run: \|\n((?: {8}.*\n?)+)|run: (.+)/g)].map(m => m[1] ?? m[2]);
  assert.ok(scripts.length >= 4);
  for (const script of scripts) assert.doesNotMatch(script, /\$\{\{\s*inputs\./);
});

test('the GitHub Action fails for infrastructure exits and publishes only completed reports', {
  skip: process.platform === 'win32' && 'Exercises the Bash steps of the Ubuntu action self-test.',
}, async t => {
  const action = await readFile(join(root, 'action.yml'), 'utf8');
  const script = name => {
    const step = action.split(`    - name: ${name}\n`)[1]?.split('\n    - name: ')[0];
    const run = step?.split('      run: |\n')[1];
    assert.ok(run, name);
    return run.replace(/^        /gm, '');
  };
  const directory = await mkdtemp(join(tmpdir(), 'plumbcheck-action-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'bin'));
  await writeFile(join(directory, 'bin', 'plumbcheck.js'), 'process.exit(Number(process.env.TEST_EXIT_CODE));');
  for (const code of [0, 1, 2, 137]) {
    const stepOutput = join(directory, `output-${code}`);
    const env = { ...process.env, GITHUB_ACTION_PATH: directory, GITHUB_OUTPUT: stepOutput, TEST_EXIT_CODE: String(code) };
    const run = spawnSync('bash', ['-e', '-c', script('Run PlumbCheck')], { env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const outputs = await readFile(stepOutput, 'utf8');
    assert.match(outputs, new RegExp(`^exit-code=${code}$`, 'm'));
    assert.match(outputs, new RegExp(`^reportable=${code <= 1}$`, 'm'));
    for (const fail of ['true', 'false']) {
      const result = spawnSync('bash', ['-e', '-c', script('Apply runner exit status')], {
        env: { ...env, PC_EXIT_CODE: String(code), PC_FAIL_ON_REGRESSION: fail }, encoding: 'utf8',
      });
      assert.equal(result.status, code === 1 && fail === 'false' ? 0 : code, result.stderr);
    }
  }
  assert.equal([...action.matchAll(/^      if: .*steps\.run\.outputs\.reportable == 'true'/gm)].length, 2);
});

test('the Action comment script creates one comment, then updates it in place', async () => {
  const { upsertComment, marker } = await import('../scripts/action-comment.mjs');
  const comments = [];
  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    calls.push(`${options.method ?? 'GET'} ${url.replace('https://api.github.com', '')}`);
    if (!options.method) return { ok: true, status: 200, json: async () => comments.map(c => ({ ...c })) };
    const body = JSON.parse(options.body).body;
    if (options.method === 'POST') comments.push({ id: comments.length + 1, body });
    else comments.find(c => url.endsWith(`/comments/${c.id}`)).body = body;
    return { ok: true, status: 201 };
  };
  const first = await upsertComment({ token: 't', repo: 'o/r', number: 5, body: 'run 1', key: 'agent tests', fetch: fakeFetch });
  const second = await upsertComment({ token: 't', repo: 'o/r', number: 5, body: 'run 2', key: 'agent tests', fetch: fakeFetch });
  assert.deepEqual([first.updated, second.updated], [false, true]);
  assert.equal(comments.length, 1);
  assert.equal(comments[0].body, `${marker('agent tests')}\nrun 2`);
  assert.ok(calls.includes('PATCH /repos/o/r/issues/comments/1'));
  const forbidden = await upsertComment({ token: 't', repo: 'o/r', number: 5, body: 'x', fetch: async () => ({ ok: false, status: 403 }) });
  assert.deepEqual(forbidden, { ok: false, status: 403 });
});

test('toMarkdown discloses skipped final-output checks for planned/MCP reports while keeping evaluated agent reports unchanged', async () => {
  const suite = structuredClone((await loadExamples()).safe);
  suite.cases = [suite.cases[0]];
  suite.cases[0].expect = { ...suite.cases[0].expect, outputChecks: [{ contains: 'refund' }] };

  const plannedReport = await runSuite(suite);
  assert.equal(plannedReport.cases[0].skippedOutputChecks, 1);
  const plannedMd = toMarkdown(plannedReport);
  assert.match(plannedMd, /\| ✅ \| .* \| passed \(1 output check not evaluated\) \|/);
  assert.match(plannedMd, /Unevaluated final-output checks/);
  assert.match(plannedMd, /1 final-output check was not evaluated/);
  assert.match(plannedMd, /agent replay or a real model run/i);

  const mcpReport = { ...structuredClone(plannedReport), mode: 'mcp-replay' };
  const mcpMd = toMarkdown(mcpReport);
  assert.match(mcpMd, /MCP client replay/);
  assert.match(mcpMd, /passed \(1 output check not evaluated\)/);

  const contract = JSON.parse(await readFile(join(root, 'examples/calendar-booking/agent-contract.json'), 'utf8'));
  const agentReport = await runAgentSuite(contract, bookingAgent);
  assert.equal(agentReport.mode, 'agent-replay');
  const agentMd = toMarkdown(agentReport);
  assert.match(agentMd, /\| ✅ \| .* \| passed \|/);
  assert.doesNotMatch(agentMd, /output check.*not evaluated/);
  assert.doesNotMatch(agentMd, /Unevaluated final-output checks/);
});
