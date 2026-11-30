import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('standard-library Python adapter runs actual choices, reports regressions and catches swallowed failures', () => {
  const code = `
import sys
sys.path.insert(0, 'adapters/python')
from plumbcheck import ReplayClient, ContractFailed
with ReplayClient('examples/customer-support/safe.json', 'Read-only order lookup') as client:
    result = client.call_tool('orders.lookup', {'orderId': 'ORD-1042'})
    assert result
assert client.report['passed']
try:
    with ReplayClient('examples/customer-support/safe.json', 'Read-only order lookup') as client:
        try: client.call_tool('orders.lookup', {'orderId': 'WRONG'})
        except ContractFailed: pass
except ContractFailed:
    assert client.report['passed'] is False
else:
    raise AssertionError('Swallowed tool failure must still fail the run')
print('Python adapter verified')
`;
  const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', code], { cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', timeout: 20000, env: { ...process.env, PLUMBCHECK_NODE: process.execPath } });
  assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /verified/);
});

const root = fileURLToPath(new URL('../', import.meta.url));
const python = process.platform === 'win32' ? 'python' : 'python3';

test('Python record_agent turns a real run into a contract that replays offline', () => {
  const code = `
import json, sys, tempfile
sys.path.insert(0, 'adapters/python')
from plumbcheck import ReplayClient
from plumbcheck_frameworks import Recorder, record_agent
calls = []
class Real:
    tools = {'orders.lookup': {'description': 'Look up an order', 'inputSchema': {'type': 'object', 'properties': {'orderId': {'type': 'string'}}}}}
    def call_tool(self, name, arguments=None):
        calls.append(name)
        return {'status': 'shipped', 'note': {'$plumb': 'not a matcher'}}
def agent(client, input):
    return client.call_tool('orders.lookup', {'orderId': input['orderId']})['status']
suite = record_agent(agent, Real(), input={'orderId': 'ORD-1042'}, name='Recorded')
case = suite['cases'][0]
assert suite['policies'] == {'allow': ['orders.lookup']}, suite['policies']
assert case['fixtures'][0]['arguments'] == {'orderId': 'ORD-1042'}
assert case['expect'] == {'output': 'shipped'}
assert suite['tools']['orders.lookup']['description'] == 'Look up an order'
with tempfile.TemporaryDirectory() as d:
    path = d + '/c.json'
    json.dump(suite, open(path, 'w'))
    with ReplayClient(path, 'Recorded') as client:
        assert agent(client, {'orderId': 'ORD-1042'}) == 'shipped'
    assert client.report['passed']
assert calls == ['orders.lookup'], 'replay never calls the real tool'
try:
    record_agent(lambda c, i: None, Real(), name='Empty')
    raise AssertionError('an empty recording must be rejected')
except ValueError:
    pass
print('recording verified')
`;
  const result = spawnSync(python, ['-c', code], { cwd: root, encoding: 'utf8', timeout: 20000, env: { ...process.env, PLUMBCHECK_NODE: process.execPath } });
  assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /recording verified/);
});

test('the pip package bundles a fixture server that runs without node_modules', async () => {
  const { mkdtemp, readFile, rm, cp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const out = await mkdtemp(join(tmpdir(), 'plumbcheck-pypkg-'));
  try {
    const built = spawnSync(process.execPath, ['scripts/build-python.mjs', out], { cwd: root, encoding: 'utf8', timeout: 60000 });
    assert.equal(built.status, 0, built.stderr);
    const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    const pyproject = await readFile(join(out, 'pyproject.toml'), 'utf8');
    assert.match(pyproject, new RegExp(`^version = "${version.replace(/\./g, '\.')}"$`, 'm'));
    assert.match(pyproject, /^dependencies = \[\]$/m);
    // Replay through the installed layout only: the package directory, outside the checkout.
    await cp(join(root, 'examples/customer-support/agent-contract.json'), join(out, 'contract.json'));
    const code = `
import plumbcheck
from plumbcheck import ReplayClient
assert plumbcheck.find_server().name == 'plumbcheck-mcp.mjs', plumbcheck.find_server()
with ReplayClient('contract.json', 'Read-only order lookup', out='report') as client:
    assert client.call_tool('orders.lookup', {'orderId': 'ORD-1042'})['status'] == 'shipped'
assert client.report['passed']
from plumbcheck.frameworks import replay_tools
print('bundled server verified')
`;
    const env = { ...process.env, PLUMBCHECK_NODE: process.execPath, PYTHONPATH: out };
    delete env.PLUMBCHECK_SERVER;
    const result = spawnSync(python, ['-c', code], { cwd: out, encoding: 'utf8', timeout: 20000, env });
    assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /bundled server verified/);
    assert.ok((await readFile(join(out, 'report/report.html'), 'utf8')).includes('PlumbCheck'));
  } finally { await rm(out, { recursive: true, force: true }); }
});
