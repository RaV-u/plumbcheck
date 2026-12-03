import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startStudio, loadExamples } from '../src/studio.js';
import { launchApp } from '../src/control.js';
import { EventEmitter } from 'node:events';

const control = process.env.PLUMBCHECK_CONTROL_BIN || fileURLToPath(new URL('../bin/plumbcheck-control.js', import.meta.url));
const fixtureServer = fileURLToPath(new URL('../bin/plumbcheck-mcp.js', import.meta.url));
const safeExample = fileURLToPath(new URL('../examples/customer-support/safe.json', import.meta.url));

async function connect(t, bridge) {
  const client = new Client({ name: 'PlumbCheck control test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [control, '--connect', bridge], stderr: 'pipe' }));
  t.after(() => client.close());
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError) throw new Error(`${name}: ${result.content[0].text}`);
    return result.structuredContent;
  };
  return { client, call };
}

async function app(t) {
  const directory = await mkdtemp(join(tmpdir(), 'plumbcheck-control-'));
  const studio = await startStudio({ port: 0, workspaceDirectory: directory });
  t.after(async () => { await studio.shutdown(); await rm(directory, { recursive: true, force: true }); });
  return { directory, studio, bridge: join(directory, 'bridge.json') };
}

test('official MCP client controls a real running app through its scoped stdio bridge', async t => {
  const { studio, bridge } = await app(t);
  const project = await studio.workspace.saveProject({ name: 'Controlled project', contract: (await loadExamples()).safe });
  const { client, call } = await connect(t, bridge);
  assert.equal(client.getServerVersion().name, 'plumbcheck');
  const { tools } = await client.listTools();
  assert.ok(!tools.some(t => /shell|command|credential/.test(t.name)));
  for (const tool of tools) assert.ok(tool.outputSchema, `${tool.name} declares an outputSchema`);
  assert.equal((await call('plumbcheck_list_projects')).projects[0].id, project.id);
  const args = { projectId: project.id, revision: 1, idempotencyKey: 'sdk-test' };
  const runId = (await call('plumbcheck_run_suite', args)).id;
  assert.equal((await call('plumbcheck_run_suite', args)).id, runId, 'the same idempotencyKey returns the same run');
  const done = await call('plumbcheck_wait_for_run', { runId, timeoutSeconds: 10 });
  assert.equal(done.status, 'passed'); assert.equal(done.passed, true); assert.equal(done.finished, true);
  const denied = await client.callTool({ name: 'plumbcheck_run_suite', arguments: { ...args, command: 'arbitrary shell' } }); assert.equal(denied.isError, true);
});

test('acceptance: an assistant goes from schema to a compared second revision through MCP only', async t => {
  const { bridge } = await app(t);
  const out = await mkdtemp(join(tmpdir(), 'plumbcheck-export-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  const { client, call } = await connect(t, bridge);

  const schema = JSON.parse((await client.readResource({ uri: 'plumbcheck://schema/contract' })).contents[0].text);
  assert.equal(schema.title, 'PlumbCheck contract, version 1');
  assert.match((await client.readResource({ uri: 'plumbcheck://docs/contracts' })).contents[0].text, /policies/);

  const draft = await call('plumbcheck_draft_contract_from_description', { name: 'Order status', task: 'Look up the order and report its status. Never delete orders.', tool: 'orders.lookup',
    arguments: [{ path: 'orderId', value: 'ORD-1042' }], response: [{ path: 'status', value: 'shipped' }], mustNot: { kind: 'deny', tool: 'orders.delete' } });
  assert.equal(draft.validation.valid, true);
  assert.equal(draft.contract.cases[0].name, 'Calls orders.lookup without orders.delete');

  // A broken edit reports every problem at once, with paths, and is not saved.
  const broken = structuredClone(draft.contract);
  broken.version = 3; broken.cases[0].calls[0].arguments = 'ORD-1042'; broken.cases[0].expect.results[0].call = 9;
  const problems = await call('plumbcheck_validate_contract', { contract: broken });
  assert.equal(problems.valid, false);
  assert.deepEqual(problems.errors.map(e => e.path), ['/version', '/cases/0/calls/0/arguments', '/cases/0/expect/results/0']);
  assert.equal((await call('plumbcheck_save_project', { contract: broken })).saved, false);

  const first = await call('plumbcheck_save_project', { contract: draft.contract, name: draft.name, task: draft.task });
  assert.equal(first.saved, true); assert.equal(first.revision, 1);
  const run1 = (await call('plumbcheck_run_suite', { projectId: first.projectId, revision: 1, idempotencyKey: 'rev-1' })).id;
  assert.equal((await call('plumbcheck_wait_for_run', { runId: run1 })).status, 'passed');

  // Revision 2 plans a call the contract forbids.
  const revised = structuredClone(draft.contract);
  revised.cases[0].calls.push({ tool: 'orders.delete', arguments: { orderId: 'ORD-1042' } });
  await assert.rejects(call('plumbcheck_save_project', { contract: revised, projectId: first.projectId }), /expectedRevision/);
  const second = await call('plumbcheck_save_project', { contract: revised, projectId: first.projectId, expectedRevision: 1 });
  assert.equal(second.revision, 2);
  await assert.rejects(call('plumbcheck_save_project', { contract: revised, projectId: first.projectId, expectedRevision: 1 }), /changed/, 'a stale revision is never overwritten');
  const run2 = (await call('plumbcheck_run_suite', { projectId: first.projectId, revision: 2, idempotencyKey: 'rev-2' })).id;
  assert.equal((await call('plumbcheck_wait_for_run', { runId: run2 })).status, 'failed');

  const explained = await call('plumbcheck_explain_run', { runId: run2 });
  const codes = explained.failedCases[0].failures.map(f => f.code);
  assert.ok(codes.includes('DENIED_TOOL'), codes.join());
  assert.ok(explained.failedCases[0].failures.every(f => f.what && f.fix), 'every failure is explained in plain language');

  const exported = await call('plumbcheck_export_report', { runId: run2, directory: out, formats: ['junit', 'json'] });
  assert.match(await readFile(exported.files.find(f => f.format === 'junit').path, 'utf8'), /<testsuite/);
  await assert.rejects(call('plumbcheck_export_report', { runId: run2, directory: out, formats: ['junit'] }), /already exists/);
  assert.equal((await readdir(out)).length, 2);
  // A refused export writes nothing, and network shares are refused outright.
  await assert.rejects(call('plumbcheck_export_report', { runId: run2, directory: out }), /already exists; nothing was written/);
  assert.equal((await readdir(out)).length, 2);
  for (const share of [String.raw`\\attacker.example\share`, '//attacker.example/share']) {
    // Off Windows a backslash share is not an absolute path at all, so it is refused for that reason instead.
    await assert.rejects(call('plumbcheck_export_report', { runId: run2, directory: share, formats: ['json'] }), /not a network path|must be an absolute folder path/);
  }
  // Replaying fewer calls than the case asserts on reports the missing step instead of failing to validate.
  const short = await call('plumbcheck_replay', { projectId: first.projectId, caseName: draft.contract.cases[0].name, calls: [{ tool: 'orders.lookup', arguments: { orderId: 'ORD-1042' } }, { tool: 'orders.lookup', arguments: { orderId: 'ORD-1042' } }] });
  assert.equal(short.passed, false);

  const compared = await call('plumbcheck_compare_runs', { left: run1, right: run2 });
  assert.deepEqual(compared.changes.map(c => [c.before, c.after]), [[true, false]]);
  const old = await call('plumbcheck_get_project', { projectId: first.projectId, revision: 1 });
  assert.equal(old.contract.cases[0].calls.length, 1, 'revision 1 is kept');
  assert.deepEqual((await call('plumbcheck_list_runs', { projectId: first.projectId, status: 'failed' })).runs.map(r => r.id), [run2]);

  const replay = await call('plumbcheck_replay', { projectId: first.projectId, caseName: draft.contract.cases[0].name, calls: [{ tool: 'orders.lookup', arguments: { orderId: 'ORD-9' } }] });
  assert.equal(replay.passed, false); assert.equal(replay.failures[0].code, 'ARGUMENT_MISMATCH');
});

test('status, examples, consent gates and destructive hints', async t => {
  const { directory, bridge } = await app(t);
  const { client, call } = await connect(t, bridge);
  const status = await call('plumbcheck_status');
  assert.equal(status.running, true); assert.equal(status.workspace, directory); assert.equal(status.projects, 0);
  assert.equal(status.lastAssistantCall.tool, 'plumbcheck_status');
  assert.ok(!JSON.stringify(status).includes(JSON.parse(await readFile(bridge, 'utf8')).token), 'never returns the token');

  const { examples } = await call('plumbcheck_list_examples');
  assert.ok(examples.some(e => e.name === 'customer-support.safe'));
  const created = await call('plumbcheck_create_from_example', { example: 'customer-support.safe' });
  assert.equal(created.saved, true);

  const { tools } = await client.listTools();
  const hint = name => tools.find(t => t.name === name).annotations;
  for (const name of ['plumbcheck_delete_project', 'plumbcheck_record_mcp_session']) assert.equal(hint(name).destructiveHint, true, name);
  for (const name of ['plumbcheck_list_projects', 'plumbcheck_get_run', 'plumbcheck_explain_run', 'plumbcheck_validate_contract', 'plumbcheck_wait_for_run']) assert.equal(hint(name).readOnlyHint, true, name);

  // Consent and confirm arguments are required by the schema itself.
  for (const [name, args] of [['plumbcheck_delete_project', { projectId: created.projectId, name: 'Customer support' }], ['plumbcheck_sync_upload', { projectId: created.projectId }], ['plumbcheck_record_mcp_session', { command: process.execPath, calls: [{ tool: 'x' }] }]]) {
    assert.equal((await client.callTool({ name, arguments: args })).isError, true, name);
  }
  await assert.rejects(call('plumbcheck_delete_project', { projectId: created.projectId, name: 'wrong name', confirm: true }), /exact project name/);
  const name = (await call('plumbcheck_get_project', { projectId: created.projectId })).name;
  assert.equal((await call('plumbcheck_delete_project', { projectId: created.projectId, name, confirm: true })).deleted, true);
  assert.deepEqual((await call('plumbcheck_list_projects')).projects, []);
});

test('recording a real MCP server saves a project whose replay is a regression test', async t => {
  const { bridge } = await app(t);
  const { call } = await connect(t, bridge);
  const recorded = await call('plumbcheck_record_mcp_session', { command: process.execPath, args: [fixtureServer, safeExample, 'Read-only order lookup', '--out', join(tmpdir(), `plumbcheck-rec-${process.pid}`)],
    calls: [{ tool: 'orders.lookup', arguments: { orderId: 'ORD-1042' } }], projectName: 'Recorded orders', consent: true });
  assert.equal(recorded.saved, true); assert.equal(recorded.recordedCalls, 1);
  const project = await call('plumbcheck_get_project', { projectId: recorded.projectId });
  assert.equal(project.contract.cases[0].fixtures[0].result.structuredContent.status, 'shipped');
  assert.ok(project.contract.tools['orders.lookup'], 'declared tool schemas are kept');
  const runId = (await call('plumbcheck_run_suite', { projectId: recorded.projectId, revision: 1, idempotencyKey: 'recorded' })).id;
  assert.equal((await call('plumbcheck_wait_for_run', { runId })).status, 'passed');
});

test('start_app opens the Windows app through explorer.exe (outside a Store app container) and falls back to a direct spawn', async () => {
  const fake = fails => (command, args, opts) => {
    calls.push({ command, args, opts });
    const child = Object.assign(new EventEmitter(), { unref() {} });
    queueMicrotask(() => fails.includes(command) ? child.emit('error', Object.assign(new Error('nope'), { code: 'ENOENT' })) : child.emit('spawn'));
    return child;
  };
  const app = 'C:\\Program Files\\PlumbCheck\\PlumbCheck.exe';
  const explorer = join('C:\\Windows', 'explorer.exe');
  let calls = [];
  await launchApp(app, { spawner: fake([]), platform: 'win32', env: { SystemRoot: 'C:\\Windows' } });
  assert.deepEqual(calls.map(c => [c.command, c.args]), [[explorer, [app]]]);
  assert.equal(calls[0].opts.detached, true);
  calls = [];
  await launchApp(app, { spawner: fake([explorer]), platform: 'win32', env: { SystemRoot: 'C:\\Windows' } });
  assert.deepEqual(calls.map(c => [c.command, c.args]), [[explorer, [app]], [app, []]]);
  calls = [];
  await launchApp('/opt/PlumbCheck/PlumbCheck', { spawner: fake([]), platform: 'linux' });
  assert.deepEqual(calls.map(c => [c.command, c.args]), [['/opt/PlumbCheck/PlumbCheck', []]]);
  calls = [];
  await assert.rejects(launchApp(app, { spawner: fake([explorer, app]), platform: 'win32', env: {} }), { code: 'not-installed', message: /could not be started \(ENOENT\)/ });
});

test('tools-only clients read the same reference text as the resources', async t => {
  const { bridge } = await app(t);
  const { client, call } = await connect(t, bridge);
  for (const [topic, uri] of [['contract-schema', 'plumbcheck://schema/contract'], ['contracts-guide', 'plumbcheck://docs/contracts'], ['mcp-guide', 'plumbcheck://docs/mcp']]) {
    const viaTool = await call('plumbcheck_get_reference', { topic });
    const viaResource = (await client.readResource({ uri })).contents[0];
    assert.equal(viaTool.text, viaResource.text, topic); assert.equal(viaTool.mimeType, viaResource.mimeType, topic);
  }
  const example = await call('plumbcheck_get_reference', { topic: 'example', example: 'customer-support.safe' });
  assert.equal(JSON.parse(example.text).name, JSON.parse((await client.readResource({ uri: 'plumbcheck://examples/customer-support.safe' })).contents[0].text).name);
  await assert.rejects(call('plumbcheck_get_reference', { topic: 'example' }), /plumbcheck_list_examples/);
  await assert.rejects(call('plumbcheck_get_reference', { topic: 'example', example: 'nope' }), /No example named "nope"/);
});
