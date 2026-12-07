// Recording real runs into replayable contracts (CLI, API and MCP proxy).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordAgent, recordingToContract, toolClient, escapeArguments } from '../src/record.js';
import { runAgentSuite } from '../src/agent-runner.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'bin', 'plumbcheck.js');
const mcp = join(root, 'bin', 'plumbcheck-mcp.js');
const temp = async t => { const dir = await mkdtemp(join(tmpdir(), 'plumbcheck-record-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };
const agent = async (client, { input }) => {
  const order = (await client.callTool({ name: 'orders.lookup', arguments: { orderId: input.orderId } })).structuredContent;
  return { status: order.status };
};
const tools = { 'orders.lookup': async ({ orderId }) => ({ structuredContent: { orderId, status: 'shipped' } }) };

test('recordAgent calls the real tools once and produces a contract that replays green', async () => {
  let real = 0;
  const counted = { 'orders.lookup': async args => { real++; return tools['orders.lookup'](args); } };
  const suite = await recordAgent({ agent, tools: counted, input: { orderId: 'A-1' }, name: 'Lookup' });
  assert.equal(real, 1);
  assert.deepEqual(suite.policies.allow, ['orders.lookup']);
  assert.deepEqual(suite.cases[0].expect, { output: { status: 'shipped' } });
  const replay = await runAgentSuite(suite, agent);
  assert.equal(replay.passed, true);
  assert.equal(real, 1, 'replay never touches the real tools');
  const regressed = await runAgentSuite(suite, async client => { await client.callTool({ name: 'orders.lookup', arguments: { orderId: 'WRONG' } }); return { status: 'shipped' }; });
  assert.equal(regressed.passed, false);
});

test('recordings append to an existing agent contract and reject duplicate case names', async () => {
  const first = await recordAgent({ agent, tools, input: { orderId: 'A-1' }, name: 'One' });
  const both = await recordAgent({ agent, tools, input: { orderId: 'A-2' }, name: 'Two', existing: first });
  assert.deepEqual(both.cases.map(c => c.name), ['One', 'Two']);
  await assert.rejects(recordAgent({ agent, tools, input: { orderId: 'A-3' }, name: 'One', existing: both }), /already has a case/);
  assert.throws(() => recordingToContract({ fixtures: [], output: undefined }), /Nothing was recorded/);
});

test('append preflight rejects invalid destinations before real calls and preserves policies on success', async () => {
  let calls = 0;
  const counted = { 'orders.lookup': async args => { calls++; return tools['orders.lookup'](args); } };
  const existing = await recordAgent({ agent, tools, input: { orderId: 'A-1' }, name: 'One' });
  existing.policies = { allow: ['orders.lookup'], deny: ['other'], requireApproval: ['sensitive'] };
  for (const [destination, name] of [[existing, 'One'], [{ ...existing, cases: 'invalid' }, 'Two'], [{ ...existing, cases: [{ name: 'planned', calls: [] }] }, 'Two']]) {
    await assert.rejects(recordAgent({ agent, tools: counted, input: { orderId: 'A-2' }, name, existing: destination }));
    assert.equal(calls, 0);
  }
  const result = await recordAgent({ agent, tools: counted, input: { orderId: 'A-2' }, name: 'Two', existing });
  assert.equal(calls, 1);
  assert.deepEqual(result.cases[0], existing.cases[0]);
  assert.deepEqual(result.policies, existing.policies);
});

test('CLI append preflights destinations before invoking tools', async t => {
  const dir = await temp(t);
  const out = join(dir, 'contract.json');
  const count = join(dir, 'calls');
  const agentFile = join(dir, 'agent.mjs');
  const toolsFile = join(dir, 'tools.mjs');
  await writeFile(agentFile, `export default async client => client.callTool({ name: 'lookup', arguments: {} });`);
  await writeFile(toolsFile, `import { appendFileSync } from 'node:fs'; export default { lookup: async () => { appendFileSync(${JSON.stringify(count)}, 'x'); return {}; } };`);
  const run = name => spawnSync(process.execPath, [cli, 'record', '--agent', agentFile, '--tools', toolsFile, '--out', out, '--append', '--name', name], { cwd: root, encoding: 'utf8' });
  assert.equal(run('One').status, 0);
  const existing = JSON.parse(await readFile(out, 'utf8'));
  for (const destination of [existing, { ...existing, cases: 'invalid' }, { ...existing, cases: [{ name: 'planned', calls: [] }] }]) {
    await writeFile(out, JSON.stringify(destination));
    assert.equal(run('One').status, 2);
    assert.equal(await readFile(count, 'utf8'), 'x');
  }
  await writeFile(out, JSON.stringify(existing));
  assert.equal(run('Two').status, 0);
  assert.equal(await readFile(count, 'utf8'), 'xx');
  const result = JSON.parse(await readFile(out, 'utf8'));
  assert.deepEqual(result.cases.map(c => c.name), ['One', 'Two']);
  assert.deepEqual(result.policies, existing.policies);
});

test('recorded $plumb-shaped data stays literal and an agent error is reported with what was captured', async () => {
  assert.deepEqual(escapeArguments({ q: { $plumb: 'any' } }), { q: { $plumb: 'literal', value: { $plumb: 'any' } } });
  await assert.rejects(recordAgent({ agent: async client => { await client.callTool({ name: 'orders.lookup', arguments: { orderId: 'X' } }); throw new Error('boom'); }, tools, name: 'x' }), error => /boom/.test(error.message) && error.fixtures.length === 1);
  assert.throws(() => toolClient({}), /no tool functions/);
  await assert.rejects(toolClient(tools).callTool({ name: 'nope', arguments: {} }), /Unknown tool/);
});

test('plumbcheck record writes a contract, refuses to overwrite, and the recording replays green', async t => {
  const dir = await temp(t);
  const out = join(dir, 'recorded.json');
  const args = ['record', '--agent', 'examples/customer-support/support-agent.js', '--tools', 'examples/customer-support/sandbox-tools.js', '--input-json', '{"orderId":"ORD-1042","sendUpdate":true}', '--out', out];
  const first = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' });
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stderr, /REAL tools/);
  const again = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' });
  assert.equal(again.status, 2);
  assert.match(again.stderr, /already exists/);
  const replay = spawnSync(process.execPath, [cli, 'run', out, '--agent', 'examples/customer-support/support-agent.js'], { cwd: root, encoding: 'utf8' });
  assert.equal(replay.status, 0, replay.stdout);
  const broken = spawnSync(process.execPath, [cli, 'run', out, '--agent', 'examples/customer-support/regressed-agent.js'], { cwd: root, encoding: 'utf8' });
  assert.equal(broken.status, 1);
});

test('plumbcheck-mcp record proxies a real MCP server and saves its calls and tool schemas', async t => {
  const dir = await temp(t);
  const out = join(dir, 'mcp.json');
  // The "real" server is PlumbCheck's own fixture server for a passing case.
  const proxy = spawn(process.execPath, [mcp, 'record', '--out', out, '--name', 'Lookup via MCP', '--', process.execPath, mcp, join(root, 'examples/customer-support/safe.json'), 'Read-only order lookup'], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  proxy.stdout.on('data', d => { stdout += d; });
  proxy.stderr.on('data', d => { stderr += d; });
  const send = message => proxy.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const waitFor = async id => { const deadline = Date.now() + 5000; while (!stdout.split('\n').some(l => l.includes(`"id":${id}`))) { if (Date.now() > deadline) assert.fail(`no response ${id}: ${stderr}`); await new Promise(r => setTimeout(r, 20)); } };
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }); await waitFor(1);
  send({ method: 'notifications/initialized' });
  send({ id: 2, method: 'tools/list', params: {} }); await waitFor(2);
  send({ id: 3, method: 'tools/call', params: { name: 'orders.lookup', arguments: { orderId: 'ORD-1042' } } }); await waitFor(3);
  proxy.stdin.end();
  const code = await new Promise(resolve => proxy.on('close', resolve));
  assert.equal(code, 0, stderr);
  const suite = JSON.parse(await readFile(out, 'utf8'));
  assert.equal(suite.cases[0].fixtures.length, 1);
  assert.equal(suite.cases[0].fixtures[0].tool, 'orders.lookup');
  assert.equal(suite.cases[0].fixtures[0].result.structuredContent.status, 'shipped');
  assert.ok(suite.tools['orders.lookup'].inputSchema, 'tool schema captured from tools/list');
  await writeFile(join(dir, 'unused'), '');
});
