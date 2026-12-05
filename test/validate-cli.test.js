// `plumbcheck validate` checks contract structure only: no agent, no model, no report.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/plumbcheck.js', import.meta.url));
const temp = async t => { const dir = await mkdtemp(join(tmpdir(), 'plumbcheck-validate-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };
const validate = (dir, ...args) => spawnSync(process.execPath, [cli, 'validate', ...args], { cwd: dir, encoding: 'utf8', timeout: 10_000 });
const write = (dir, name, value) => writeFile(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));

const planned = {
  version: 1, name: 'Synthetic planned',
  cases: [{ name: 'lookup', calls: [{ tool: 'orders.lookup', arguments: { id: 'A-1' } }], fixtures: [{ tool: 'orders.lookup', arguments: { id: 'A-1' }, result: { status: 'open' } }] }],
};
const agent = {
  version: 1, name: 'Synthetic agent',
  cases: [{ name: 'lookup', input: { id: 'A-1' }, fixtures: [{ tool: 'orders.lookup', arguments: { id: 'A-1' }, result: { status: 'open' } }], expect: { output: 'open' } }],
};

test('validate accepts valid planned and agent contracts, detecting the mode, and writes nothing', async t => {
  const dir = await temp(t);
  await write(dir, 'planned.json', planned);
  await write(dir, 'agent.json', agent);
  const a = validate(dir, 'planned.json');
  assert.equal(a.status, 0, a.stderr);
  assert.match(a.stdout, /valid planned-mode contract \(1 case\(s\)\)/);
  const b = validate(dir, 'agent.json');
  assert.equal(b.status, 0, b.stderr);
  assert.match(b.stdout, /valid agent-mode contract/);
  const c = validate(dir, 'agent.json', '--mode', 'agent');
  assert.equal(c.status, 0, c.stderr);
  assert.deepEqual((await readdir(dir)).sort(), ['agent.json', 'planned.json']);
});

test('validate reports every structural problem with its path and exits 2', async t => {
  const dir = await temp(t);
  await write(dir, 'bad.json', { version: 2, name: 'Bad', cases: [{ name: 'x', calls: [], fixtures: 'nope', expect: { callOrder: 'a' } }] });
  const r = validate(dir, 'bad.json');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not a valid planned-mode contract\. 4 problem\(s\)/);
  assert.match(r.stderr, /\/version {2}version must be 1/);
  assert.match(r.stderr, /\/cases\/0\/calls {2}x: calls must not be empty/);
  assert.match(r.stderr, /\/cases\/0\/fixtures {2}x: fixtures must be an array/);
  assert.match(r.stderr, /\/cases\/0\/expect\/callOrder /);
  const root = await write(dir, 'array.json', []).then(() => validate(dir, 'array.json'));
  assert.equal(root.status, 2);
  assert.match(root.stderr, /^ {2}\/ {2}/m);
});

test('an explicit --mode checks agent-mode rules and overrides detection', async t => {
  const dir = await temp(t);
  await write(dir, 'agent.json', agent);
  const asPlanned = validate(dir, 'agent.json', '--mode', 'planned');
  assert.equal(asPlanned.status, 2);
  assert.match(asPlanned.stderr, /\/cases\/0 {2}unknown case field "input"/);
  await write(dir, 'empty-agent.json', { ...agent, cases: [{ name: 'empty', input: {}, fixtures: [] }] });
  const empty = validate(dir, 'empty-agent.json', '--mode', 'agent');
  assert.equal(empty.status, 2);
  assert.match(empty.stderr, /not a valid agent-mode contract/);
  assert.match(empty.stderr, /\/cases\/0 {2}empty: agent case needs a fixture or an explicit assertion/);
});

test('validate gives clear diagnostics for malformed JSON and bad arguments', async t => {
  const dir = await temp(t);
  await write(dir, 'broken.json', '{"version": 1,');
  const broken = validate(dir, 'broken.json');
  assert.equal(broken.status, 2);
  assert.match(broken.stderr, /PlumbCheck: broken\.json is not valid JSON: /);
  for (const args of [[], ['broken.json', '--mode'], ['broken.json', '--mode', 'model'], ['broken.json', '--agent', 'x.js'], ['missing.json']]) {
    const r = validate(dir, ...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /^PlumbCheck: /);
  }
});
