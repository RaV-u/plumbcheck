// Usage: node scripts/release-check.mjs [release-readiness.json] [--runtime <mcp-runtime dir>] [--mcpb <file>]
// Exit 0 only when every required gate is verified. A gate is required when its scope is
// "1.0" or missing (fail closed). "experimental" and "post-1.0" gates are reported, never blocking.
// --bundle (used by `npm run release:check` and CI) also bundles the MCP runtime and proves it answers
// initialize + tools/list over stdio from a folder with no node_modules. --runtime checks a packaged
// runtime with its own node.exe; --mcpb checks a built Claude Desktop Extension. Without these flags
// only the gates are read, so the release workflow can run it on a bare checkout.
import { readFile, mkdtemp, rm, access } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';

const argv = process.argv.slice(2);
const flag = name => { const i = argv.indexOf(name); if (i < 0) return undefined; const value = argv.splice(i, 2)[1]; if (!value) { console.error(`${name} needs a value.`); process.exit(2); } return resolve(value); };
const runtimeDir = flag('--runtime'), mcpbFile = flag('--mcpb');
// --only-runtime: packaging checks only (desktop build), without the release gates.
const onlyRuntime = argv.includes('--only-runtime') && argv.splice(argv.indexOf('--only-runtime'), 1);
const bundle = argv.includes('--bundle') && argv.splice(argv.indexOf('--bundle'), 1);
const file = argv[0] ? resolve(argv[0]) : new URL('../release-readiness.json', import.meta.url);
const checkRuntime = bundle || runtimeDir || mcpbFile;
// A Map, not an object literal: a scope such as "constructor" must not match an inherited property.
const nonBlocking = new Map([['experimental', 'EXPERIMENTAL'], ['post-1.0', 'POST-1.0']]);

let gate = onlyRuntime ? { version: 1, channel: 'packaging', required: [] } : undefined;
if (!onlyRuntime) try {
  gate = JSON.parse(await readFile(file, 'utf8'));
  if (gate?.version !== 1 || !Array.isArray(gate.required) || !gate.required.length) throw new Error('expected { version: 1, required: [ at least one gate ] }');
  const ids = new Set();
  for (const [index, item] of gate.required.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.id !== 'string' || !item.id || typeof item.status !== 'string') throw new Error(`gate ${index} needs a string id and status`);
    if (ids.has(item.id)) throw new Error(`gate "${item.id}" is listed twice`);
    ids.add(item.id);
  }
} catch (error) {
  console.error(`Release check cannot read its gates: ${error.message}`);
  process.exit(2);
}

const open = [];
for (const item of gate.required) {
  const detail = item.evidence || item.reason || '(no evidence or reason recorded)';
  const label = typeof item.scope === 'string' ? nonBlocking.get(item.scope) : undefined;
  if (label) { console.log(`${label} ${item.status} ${item.id}: ${detail}`); continue; }
  const verified = item.status === 'verified';
  if (!verified) open.push(item.id);
  console.log(`${verified ? 'PASS' : 'OPEN'} ${item.id}${item.scope === undefined ? ' (no scope: treated as required)' : ''}: ${detail}`);
}
if (checkRuntime) {
  const { smokeTest, checkMcpb } = await import('./mcp-smoke.mjs');
  const { createControlServer } = await import('../src/control.js');
  const expected = Object.keys(createControlServer(async () => ({}))._registeredTools).sort();
  const verify = async (label, dir, node) => {
    try {
      for (const path of ['schema/contract-v1.schema.json', 'docs/CONTRACTS.md', 'docs/MCP.md', 'examples/customer-support/safe.json', 'web/index.html']) await access(join(dir, path)).catch(() => { throw new Error(`missing ${path}`); });
      const { tools } = await smokeTest(join(dir, 'bin', 'plumbcheck-control.js'), { node, cwd: dir });
      const missing = expected.filter(name => !tools.includes(name));
      if (missing.length) throw new Error(`tools/list lacks ${missing.join(', ')}`);
      await smokeTest(join(dir, 'bin', 'plumbcheck-mcp.js'), { node, cwd: dir, args: ['examples/customer-support/safe.json', 'Read-only order lookup', '--out', join(tmpdir(), 'plumbcheck-release-report')] });
      console.log(`PASS ${label}: initialize and tools/list answered (${tools.length} tools).`);
    } catch (error) { open.push(label); console.error(`OPEN ${label}: ${error.message}`); }
  };
  const scratch = await mkdtemp(join(tmpdir(), 'plumbcheck-runtime-'));
  try {
    if (bundle) {
      const { bundleRuntime } = await import('./bundle-mcp.mjs');
      await bundleRuntime(join(scratch, 'runtime'));
      await verify('mcp-runtime-bundle', join(scratch, 'runtime'));
    }
    // The Windows runtime ships its own node.exe; elsewhere (and in tests) the current Node runs it.
    if (runtimeDir) await verify('packaged-mcp-runtime', runtimeDir, await access(join(runtimeDir, 'node.exe')).then(() => join(runtimeDir, 'node.exe'), () => process.execPath));
    if (mcpbFile) {
      try { const { tools } = await checkMcpb(mcpbFile, join(scratch, 'mcpb')); console.log(`PASS claude-desktop-extension: manifest valid, ${tools.length} tools answered.`); }
      catch (error) { open.push('claude-desktop-extension'); console.error(`OPEN claude-desktop-extension: ${error.message}`); }
    }
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

if (open.length) {
  console.error(`Release blocked by ${open.length} unverified required gate${open.length === 1 ? '' : 's'}: ${open.join(', ')}. Channel: ${gate.channel ?? 'unknown'}.`);
  process.exitCode = 1;
} else console.log(`All required gates verified. Channel: ${gate.channel ?? 'unknown'}.`);
