// The real stdio control server against a fake PlumbCheck app (bridge), through the official SDK client.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const control = join(root, 'bin', 'plumbcheck-control.js');
const token = (c = 'a') => c.repeat(64);

async function fakeApp(t, handler) {
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const { tool, arguments: args } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const [status, body] = await handler({ tool, args, auth: req.headers.authorization });
    res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

async function connect(t, bridge) {
  let stderr = '';
  const transport = new StdioClientTransport({ command: process.execPath, args: [control, '--connect', bridge], stderr: 'pipe' });
  transport.stderr.on('data', chunk => { stderr += chunk; });
  const client = new Client({ name: 'plumbcheck-control-compat', version: '1.0.0' });
  await client.connect(transport);
  t.after(() => client.close());
  return { client, stderr: () => stderr, call: (name, args = {}) => client.callTool({ name, arguments: args }) };
}

async function bridgeDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'plumbcheck-fake-bridge-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'bridge.json');
  return { file, write: value => writeFile(file, JSON.stringify(value)) };
}

test('with no app running, tools say so plainly instead of ENOENT or fetch failed', async t => {
  const { file } = await bridgeDir(t);
  const { call } = await connect(t, file);
  const listed = await call('plumbcheck_list_projects');
  assert.equal(listed.isError, true);
  assert.equal(listed.content[0].text, "PlumbCheck isn't running. Open the PlumbCheck app (or call plumbcheck_start_app).");
  const status = await call('plumbcheck_status');
  assert.equal(status.isError, undefined); assert.equal(status.structuredContent.running, false);
  // Offline tools still work without the app.
  const valid = await call('plumbcheck_validate_contract', { contract: { version: 1, name: 'x', cases: [{ name: 'a', calls: [{ tool: 't', arguments: {} }], fixtures: [{ tool: 't', arguments: {}, result: {} }] }] } });
  assert.equal(valid.structuredContent.valid, true);
});

test('a bridge left by a crashed app (dead pid) reads as not running', async t => {
  const { file, write } = await bridgeDir(t);
  const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
  await write({ version: 1, url: 'http://127.0.0.1:9', token: token(), pid: Number(dead) });
  const { call } = await connect(t, file);
  assert.match((await call('plumbcheck_list_projects')).content[0].text, /isn't running/);
});

test('a restarted app on a new port is found by rereading bridge.json once', async t => {
  const { file, write } = await bridgeDir(t);
  const url = await fakeApp(t, async () => [200, { projects: [] }]);
  await write({ version: 1, url: 'http://127.0.0.1:1', token: token() });
  const { call, stderr } = await connect(t, file);
  setTimeout(() => write({ version: 1, url, token: token() }), 100); // the "restart" lands during the retry delay
  const listed = await call('plumbcheck_list_projects');
  assert.equal(listed.isError, undefined, listed.content[0].text);
  assert.deepEqual(listed.structuredContent, { projects: [] });
  assert.match(stderr(), /closed or restarted; retrying/);
});

test('an app that stays down after the retry gets an actionable message', async t => {
  const { file, write } = await bridgeDir(t);
  await write({ version: 1, url: 'http://127.0.0.1:1', token: token() });
  const { call } = await connect(t, file);
  const text = (await call('plumbcheck_list_projects')).content[0].text;
  assert.match(text, /closed or restarted and is not answering/); assert.doesNotMatch(text, /fetch failed/);
});

test('a rotated token is picked up from bridge.json; a still-wrong one says to reconnect', async t => {
  const { file, write } = await bridgeDir(t);
  let current = token('b');
  const url = await fakeApp(t, async ({ auth }) => auth === `Bearer ${current}` ? [200, { projects: [] }] : [401, { error: 'no' }]);
  await write({ version: 1, url, token: token('a') });
  const { call } = await connect(t, file);
  setTimeout(() => write({ version: 1, url, token: current }), 0);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal((await call('plumbcheck_list_projects')).isError, undefined);
  current = token('c');
  assert.equal((await call('plumbcheck_list_projects')).content[0].text, 'PlumbCheck rotated its connection token; restart the assistant connection.');
});

test('an invalid descriptor names the wrong field and never prints the token', async t => {
  const { file, write } = await bridgeDir(t);
  const secret = 'f'.repeat(63) + 'Z';
  await write({ version: 1, url: 'http://127.0.0.1:5', token: secret });
  const { call } = await connect(t, file);
  const text = (await call('plumbcheck_list_projects')).content[0].text;
  assert.match(text, /the "token" field is wrong/); assert.ok(!text.includes(secret));
  await write({ version: 1, url: 'http://example.com:5', token: token() });
  assert.match((await call('plumbcheck_list_projects')).content[0].text, /the "url" field is wrong/);
});

test('an install without its dependencies explains itself on stderr and exits non-zero', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'plumbcheck-broken-runtime-'));
  try {
    for (const name of ['bin', 'src', 'package.json']) await cp(join(root, name), join(dir, name), { recursive: true });
    const run = spawnSync(process.execPath, [join(dir, 'bin', 'plumbcheck-control.js')], { encoding: 'utf8', input: '' });
    assert.equal(run.status, 3);
    assert.equal(run.stdout, '', 'stdout stays reserved for JSON-RPC');
    assert.match(run.stderr, /PlumbCheck MCP runtime is incomplete \(missing @modelcontextprotocol\/sdk\)\. Reinstall PlumbCheck\./);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
