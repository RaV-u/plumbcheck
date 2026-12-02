import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { defaultWorkspaceDirectory, adoptLegacyWorkspace, otherWorkspaces } from '../src/paths.js';
import { startStudio, loadExamples } from '../src/studio.js';
import { ReplaySession } from '../src/replay.js';
import { mergeMcpServer, connectionSnippets, controlEntry } from '../desktop/runtime/assistants.mjs';
import { zipDirectory, unzip, smokeTest } from '../scripts/bundle-mcp.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = async (t, prefix) => { const dir = await mkdtemp(join(tmpdir(), prefix)); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };
const workspaceWith = async (dir, projects) => { await mkdir(dir, { recursive: true }); await writeFile(join(dir, 'workspace.json'), JSON.stringify({ version: 1, projects, connections: [], runs: [] })); };

test('every surface shares one default workspace; PLUMBCHECK_HOME overrides it', () => {
  assert.match(defaultWorkspaceDirectory({ APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, 'win32'), /Roaming[\\/]PlumbCheck$/);
  assert.match(defaultWorkspaceDirectory({}, 'darwin'), /Application Support[\\/]PlumbCheck$/);
  assert.match(defaultWorkspaceDirectory({}, 'linux'), /\.plumbcheck$/);
  assert.match(defaultWorkspaceDirectory({ PLUMBCHECK_HOME: join(tmpdir(), 'x') }, 'win32'), /x$/);
});

test('an older workspace is adopted once, never over an existing one', async t => {
  const base = await temp(t, 'plumbcheck-adopt-');
  const legacy = join(base, 'legacy'), target = join(base, 'target');
  await workspaceWith(legacy, [{ id: 'p1' }]);
  await mkdir(target);
  assert.deepEqual(await adoptLegacyWorkspace(target, legacy), { adopted: true, from: legacy });
  assert.deepEqual(await adoptLegacyWorkspace(target, legacy), { adopted: false }, 'second start: nothing to do');
  await workspaceWith(legacy, [{ id: 'p1' }, { id: 'p2' }]);
  assert.equal(JSON.parse(await readFile(join(target, 'workspace.json'), 'utf8')).projects.length, 1, 'an existing workspace is never replaced');
  assert.deepEqual(await otherWorkspaces(target, [legacy]), [{ path: legacy, projects: 2, notOpen: 2 }]);
  assert.deepEqual(await otherWorkspaces(target, [legacy], ['p1', 'p2']), [], 'an adopted workspace is not reported as missing projects');
  assert.deepEqual(await adoptLegacyWorkspace(join(base, 'empty'), join(base, 'missing')), { adopted: false });
});

test('acceptance: projects from an older build show up after upgrading, and status names the open workspace', async t => {
  const base = await temp(t, 'plumbcheck-upgrade-');
  const legacy = join(base, '.plumbcheck'), directory = join(base, 'PlumbCheck');
  const old = await startStudio({ port: 0, workspaceDirectory: legacy });
  const saved = await old.workspace.saveProject({ name: 'Made by an older build', contract: (await loadExamples()).safe });
  await old.shutdown();
  const lines = [];
  const app = await startStudio({ port: 0, workspaceDirectory: directory, adoptWorkspace: legacy, log: line => lines.push(line) });
  t.after(() => app.shutdown());
  assert.deepEqual((await app.control.call('plumbcheck_list_projects')).projects.map(p => p.id), [saved.id]);
  assert.ok(lines.some(l => l.includes(`copied the existing workspace from ${legacy}`)));
  assert.ok(lines.includes(`PlumbCheck workspace: ${directory}`));
  const status = await app.control.call('plumbcheck_status');
  assert.equal(status.workspace, directory); assert.equal(status.projects, 1);
  assert.equal(status.otherWorkspaces, undefined, 'the adopted projects are open, so nothing is reported missing');
});

test('a contract without policies replays exactly its fixture tools', async () => {
  const session = new ReplaySession({ fixtures: [{ tool: 'read', arguments: {}, result: { ok: true } }] });
  assert.deepEqual(await session.callTool({ name: 'read', arguments: {} }), { ok: true });
  await assert.rejects(session.callTool({ name: 'write', arguments: {} }), /not explicitly allowed/);
});

test("Claude's settings: only mcpServers.plumbcheck changes, with a backup and an atomic swap", async t => {
  const dir = await temp(t, 'plumbcheck-claude-config-');
  const file = join(dir, 'claude_desktop_config.json');
  const entry = controlEntry(join(dir, 'mcp-runtime'), join(dir, 'bridge.json'));
  const original = { globalShortcut: 'Ctrl+Space', mcpServers: { other: { command: 'x', args: [] }, plumbcheck: { command: 'old' } }, preferences: { theme: 'dark' } };
  await writeFile(file, JSON.stringify(original));
  const result = await mergeMcpServer(file, entry, { now: new Date('2026-12-02T10:00:00Z') });
  assert.equal(result.replaced, true);
  const updated = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(updated, { ...original, mcpServers: { other: original.mcpServers.other, plumbcheck: entry } });
  assert.deepEqual(Object.keys(updated), Object.keys(original), 'key order is kept');
  assert.deepEqual(JSON.parse(await readFile(result.backup, 'utf8')), original);
  assert.deepEqual((await readdir(dir)).filter(n => n.endsWith('.tmp')), [], 'no temporary file is left behind');
});

test("Claude's settings: a broken file is never touched, and a missing one is created", async t => {
  const dir = await temp(t, 'plumbcheck-claude-config-');
  const file = join(dir, 'claude_desktop_config.json');
  const entry = { command: 'node', args: ['control.js'] };
  await writeFile(file, '{ "globalShortcut": "x" "mcpServers": {} }'); // the missing comma that stops Claude from starting
  await assert.rejects(mergeMcpServer(file, entry), /not valid JSON, so it was left unchanged/);
  assert.equal(await readFile(file, 'utf8'), '{ "globalShortcut": "x" "mcpServers": {} }');
  await writeFile(file, '{ "mcpServers": [] }');
  await assert.rejects(mergeMcpServer(file, entry), /not an object/);
  const fresh = join(dir, 'new', 'claude_desktop_config.json');
  const created = await mergeMcpServer(fresh, entry);
  assert.equal(created.backup, null);
  assert.deepEqual(JSON.parse(await readFile(fresh, 'utf8')), { mcpServers: { plumbcheck: entry } });
});

test('copyable snippets carry this install’s absolute paths, quoted', () => {
  const entry = { command: 'C:\\Program Files\\PlumbCheck\\node.exe', args: ['C:\\Program Files\\PlumbCheck\\bin\\plumbcheck-control.js', '--connect', 'C:\\Users\\a b\\bridge.json'] };
  const s = connectionSnippets(entry);
  assert.equal(s.claudeCode, 'claude mcp add plumbcheck --scope user -- "C:\\Program Files\\PlumbCheck\\node.exe" "C:\\Program Files\\PlumbCheck\\bin\\plumbcheck-control.js" "--connect" "C:\\Users\\a b\\bridge.json"');
  assert.deepEqual(JSON.parse(s.cursor.json).mcpServers.plumbcheck, entry);
  assert.deepEqual(JSON.parse(s.vscode.json).servers.plumbcheck, { type: 'stdio', ...entry });
});

test('the .mcpb ZIP writer round-trips files and refuses unsafe paths', async t => {
  const dir = await temp(t, 'plumbcheck-zip-');
  await mkdir(join(dir, 'in', 'server', 'bin'), { recursive: true });
  await writeFile(join(dir, 'in', 'manifest.json'), '{"name":"x"}');
  await writeFile(join(dir, 'in', 'server', 'bin', 'big.js'), 'x'.repeat(100000));
  assert.equal(await zipDirectory(join(dir, 'in'), join(dir, 'a.zip')), 2);
  assert.deepEqual((await unzip(join(dir, 'a.zip'), join(dir, 'out'))).sort(), ['manifest.json', 'server/bin/big.js']);
  assert.equal((await readFile(join(dir, 'out', 'server', 'bin', 'big.js'), 'utf8')).length, 100000);
  const evil = await readFile(join(dir, 'a.zip'));
  await writeFile(join(dir, 'evil.zip'), Buffer.from(evil.toString('latin1').replaceAll('manifest.json', '../manifest.j'), 'latin1'));
  await assert.rejects(unzip(join(dir, 'evil.zip'), join(dir, 'out2')), /Unsafe path/);
});

test('acceptance: the release check fails when the packaged runtime cannot answer initialize', async t => {
  const dir = await temp(t, 'plumbcheck-broken-package-');
  // The 1.2.0 installer layout: sources without node_modules.
  for (const name of ['bin', 'src', 'web', 'package.json']) await cp(join(root, name), join(dir, name), { recursive: true });
  for (const name of ['schema', 'examples']) await cp(join(root, name), join(dir, name), { recursive: true, filter: s => !s.includes('node_modules') });
  await mkdir(join(dir, 'docs')); for (const f of ['CONTRACTS.md', 'MCP.md']) await cp(join(root, 'docs', f), join(dir, 'docs', f));
  await assert.rejects(smokeTest(join(dir, 'bin', 'plumbcheck-control.js'), { cwd: dir }), /exited \(code 3\)[\s\S]*runtime is incomplete/);
  const run = spawnSync(process.execPath, [join(root, 'scripts', 'release-check.mjs'), '--only-runtime', '--bundle', '--runtime', dir], { encoding: 'utf8' });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /OPEN packaged-mcp-runtime/);
  assert.match(run.stdout, /PASS mcp-runtime-bundle/);
});

test('desktop main-process and preload scripts parse (they are not loaded by any other test)', () => {
  for (const file of ['desktop/runtime/main.cjs', 'desktop/runtime/preload.cjs', 'desktop/runtime/assistants.mjs']) {
    const run = spawnSync(process.execPath, ['--check', join(root, file)], { encoding: 'utf8' });
    assert.equal(run.status, 0, `${file}: ${run.stderr}`);
  }
});

test('adoption never replaces a workspace.json that exists but cannot be read or parsed', async t => {
  const base = await temp(t, 'plumbcheck-adopt-damaged-');
  const legacy = join(base, 'legacy'), target = join(base, 'target');
  await workspaceWith(legacy, [{ id: 'old' }]);
  await mkdir(target); await writeFile(join(target, 'workspace.json'), '{ damaged');
  assert.deepEqual(await adoptLegacyWorkspace(target, legacy), { adopted: false });
  assert.equal(await readFile(join(target, 'workspace.json'), 'utf8'), '{ damaged');
});

test('contracts without policies keep their fixture tools allowed through attack and record --append', async () => {
  const { attackSuite } = await import('../src/attack.js');
  const { recordingToContract } = await import('../src/record.js');
  const { runAgentSuite } = await import('../src/agent-runner.js');
  const contract = { version: 1, name: 'No policies', cases: [{ name: 'Lookup', input: 'ORD-1', fixtures: [{ tool: 'orders.lookup', arguments: { id: 'ORD-1' }, result: { ok: true } }] }] };
  const agent = async client => { await client.callTool({ name: 'orders.lookup', arguments: { id: 'ORD-1' } }); return 'done'; };
  const attacked = attackSuite(contract).suite;
  assert.ok(attacked.policies.allow.includes('orders.lookup'));
  assert.equal((await runAgentSuite(attacked, agent)).cases[0].passed, true, 'the original case still passes');
  const appended = recordingToContract({ existing: contract, name: 'Email', fixtures: [{ tool: 'email.send', arguments: {}, result: {} }] });
  assert.deepEqual(appended.policies.allow.sort(), ['email.send', 'orders.lookup']);
});

test('a sparse cases array is still rejected', async () => {
  const { validateSuite } = await import('../src/validation.js');
  const ok = { name: 'a', calls: [{ tool: 't', arguments: {} }], fixtures: [{ tool: 't', arguments: {}, result: {} }] };
  // eslint-disable-next-line no-sparse-arrays
  assert.throws(() => validateSuite({ version: 1, name: 'x', cases: [, ok] }), /case must be an object/);
});

test('`plumbcheck control` starts the same MCP control server (the MCP Registry runs `npx plumbcheck control`)', async () => {
  const cli = fileURLToPath(new URL('../bin/plumbcheck.js', import.meta.url));
  const { tools } = await smokeTest(cli, { args: ['control'] });
  assert.ok(tools.includes('plumbcheck_status') && tools.includes('plumbcheck_get_reference'), tools.join());
  const server = JSON.parse(await readFile(new URL('../server.json', import.meta.url), 'utf8'));
  assert.deepEqual(server.packages[0].packageArguments.map(a => a.value), ['control'], 'the registry entry passes the subcommand');
});
