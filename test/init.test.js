// `plumbcheck init` scaffolds a passing starter contract and a CI workflow.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initProject, starterContract, starterWorkflow, CONTRACT_PATH, WORKFLOW_PATH } from '../src/init.js';
import { validateSuite } from '../src/validation.js';
import { runSuite } from '../src/runner.js';

const cli = fileURLToPath(new URL('../bin/plumbcheck.js', import.meta.url));
const temp = async t => { const dir = await mkdtemp(join(tmpdir(), 'plumbcheck-init-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };

test('the starter contract is valid, passes, and includes a must-not case', async () => {
  const suite = validateSuite(starterContract());
  const report = await runSuite(suite);
  assert.equal(report.passed, true);
  assert.equal(report.summary.total, 2);
  assert.ok(suite.cases.some(c => c.expect?.never?.includes('orders.delete')));
});

test('the starter workflow uses the PlumbCheck action with the contract path', () => {
  const yaml = starterWorkflow();
  assert.match(yaml, /uses: stepan4002\/plumbcheck@/);
  assert.match(yaml, new RegExp(`contract: ${CONTRACT_PATH.replace('/', '\\/')}`));
  assert.match(yaml, /node-version: 22/);
});

test('init writes both files, keeps existing ones, and replaces them only with force', async t => {
  const dir = await temp(t);
  assert.deepEqual(await initProject({ directory: dir }), { written: [CONTRACT_PATH, WORKFLOW_PATH], skipped: [] });
  await writeFile(join(dir, CONTRACT_PATH), '{"mine":true}');
  assert.deepEqual(await initProject({ directory: dir }), { written: [], skipped: [CONTRACT_PATH, WORKFLOW_PATH] });
  assert.equal(await readFile(join(dir, CONTRACT_PATH), 'utf8'), '{"mine":true}');
  await initProject({ directory: dir, force: true });
  assert.equal(JSON.parse(await readFile(join(dir, CONTRACT_PATH), 'utf8')).version, 1);
});

test('init --no-workflow skips the workflow file', async t => {
  const dir = await temp(t);
  assert.deepEqual(await initProject({ directory: dir, workflow: false }), { written: [CONTRACT_PATH], skipped: [] });
});

test('the CLI init command scaffolds a contract that the CLI then runs green', async t => {
  const dir = await temp(t);
  await mkdir(join(dir, 'sub'));
  const init = spawnSync(process.execPath, [cli, 'init'], { cwd: dir, encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  assert.match(init.stdout, /created {2}plumbcheck\/agent-contract\.json/);
  assert.match(init.stdout, /Next steps/);
  const run = spawnSync(process.execPath, [cli, 'run', CONTRACT_PATH], { cwd: dir, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const bad = spawnSync(process.execPath, [cli, 'init', '--nope'], { cwd: dir, encoding: 'utf8' });
  assert.equal(bad.status, 2);
});
