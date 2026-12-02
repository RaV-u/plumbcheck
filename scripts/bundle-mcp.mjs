// Self-contained MCP runtime: the control server and the fixture server bundled with esbuild,
// plus the files they read at run time. Nothing is resolved from node_modules afterwards.
// Used by the Windows app (desktop/scripts/stage.mjs), the agent plugin and the Claude .mcpb.
import { build } from 'esbuild';
import { cp, mkdir, readdir, rm, writeFile, readFile } from 'node:fs/promises';
import { join, resolve, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateRawSync, crc32 } from 'node:zlib';
import { writeNotices } from './third-party-notices.mjs';
export { smokeTest, unzip, checkMcpb } from './mcp-smoke.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
export const SERVERS = ['plumbcheck-control', 'plumbcheck-mcp'];
// Must match what src/control.js and src/report.js read relative to the bundle.
const RESOURCES = ['schema/contract-v1.schema.json', 'docs/CONTRACTS.md', 'docs/MCP.md', 'web/index.html', 'LICENSE'];

/** Bundle into `out` (cleared first). Layout: bin/<server>.js, schema/, examples/<set>/*.json, docs/, web/index.html. */
export async function bundleRuntime(out, { clean = true } = {}) {
  out = resolve(out);
  if (clean) await rm(out, { recursive: true, force: true });
  await mkdir(join(out, 'bin'), { recursive: true });
  for (const name of SERVERS) {
    await build({
      entryPoints: [join(root, 'bin', `${name}.js`)], outfile: join(out, 'bin', `${name}.js`),
      bundle: true, platform: 'node', target: 'node22', format: 'esm', legalComments: 'eof', logLevel: 'warning',
      // Some dependencies are CommonJS and call require() for Node built-ins.
      // esbuild keeps the entry's #! line above this banner.
      banner: { js: "import { createRequire as __plumbcheckRequire } from 'node:module'; const require = __plumbcheckRequire(import.meta.url);" },
    });
  }
  const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  await writeFile(join(out, 'package.json'), JSON.stringify({ name: 'plumbcheck-mcp-runtime', version, private: true, type: 'module', license: 'MIT' }, null, 2) + '\n');
  for (const file of RESOURCES) await cp(join(root, file), join(out, file), { recursive: true });
  await cp(join(root, 'examples'), join(out, 'examples'), { recursive: true, filter: source => !source.includes(`${sep}node_modules`) && (!/\.[a-z0-9]+$/i.test(source) || source.endsWith('.json')) });
  await writeNotices(join(out, 'THIRD_PARTY_NOTICES.txt'));
  return { out, version };
}

/** Smallest correct ZIP writer (deflate, no zip64): enough for an .mcpb of a few MB. */
export async function zipDirectory(directory, destination) {
  const files = [];
  const walk = async dir => { for (const entry of await readdir(dir, { withFileTypes: true })) { const full = join(dir, entry.name); entry.isDirectory() ? await walk(full) : files.push(full); } };
  await walk(directory);
  const locals = [], centrals = []; let offset = 0;
  for (const file of files.sort()) {
    const name = Buffer.from(relative(directory, file).split(sep).join('/'));
    const data = await readFile(file), packed = deflateRawSync(data, { level: 9 }), crc = crc32(data);
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x0800, 6); header.writeUInt16LE(8, 8);
    header.writeUInt32LE(0x00210000, 10); header.writeUInt32LE(crc, 14); header.writeUInt32LE(packed.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(0x031e, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(0x00210000, 12); central.writeUInt32LE(crc, 16); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38); central.writeUInt32LE(offset, 42);
    locals.push(header, name, packed); centrals.push(central, name); offset += 30 + name.length + packed.length;
  }
  const directoryBytes = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(directoryBytes.length, 12); end.writeUInt32LE(offset, 16);
  await writeFile(destination, Buffer.concat([...locals, directoryBytes, end]));
  return files.length;
}

/** Claude Desktop Extension: manifest.json + the bundled runtime under server/. */
export async function buildMcpb(destination, { staging = join(root, 'dist', 'mcpb', 'plumbcheck') } = {}) {
  await rm(staging, { recursive: true, force: true });
  const { version } = await bundleRuntime(join(staging, 'server'));
  await cp(join(root, 'plugins', 'plumbcheck', 'assets', 'icon.png'), join(staging, 'icon.png'));
  const { createControlServer } = await import(pathToFileURL(join(root, 'src', 'control.js')).href);
  // Tool list for the install dialog comes from the real server, so it cannot drift.
  const tools = Object.entries(createControlServer(async () => ({}))._registeredTools).map(([name, tool]) => ({ name, description: tool.description.split('. ')[0].replace(/\.$/, '') + '.' }));
  const manifest = {
    manifest_version: '0.3', name: 'plumbcheck', display_name: 'PlumbCheck', version,
    description: 'Create, run and inspect PlumbCheck tests of what AI agents do with tools, through the PlumbCheck app on this computer.',
    long_description: 'Connects Claude to the PlumbCheck app running on this computer. Claude can draft and validate contracts, save projects, run offline fixture tests, wait for and explain results, export reports and compare runs. Nothing spends model credits; uploads, deletions and recording real MCP servers each need an explicit confirmation argument. Requires the PlumbCheck app (it can be started by the plumbcheck_start_app tool).',
    author: { name: 'Plumbnote', email: 'hello@plumbnote.com', url: 'https://plumbnote.com/' },
    homepage: 'https://github.com/stepan4002/plumbcheck', documentation: 'https://github.com/stepan4002/plumbcheck/blob/main/docs/ASSISTANT_INTEGRATION.md', support: 'https://github.com/stepan4002/plumbcheck/issues',
    repository: { type: 'git', url: 'https://github.com/stepan4002/plumbcheck' }, license: 'MIT', icon: 'icon.png',
    server: { type: 'node', entry_point: 'server/bin/plumbcheck-control.js', mcp_config: { command: 'node', args: ['${__dirname}/server/bin/plumbcheck-control.js'], env: {} } },
    tools, prompts_generated: true,
    keywords: ['testing', 'agents', 'mcp', 'tool-calls', 'regression'],
    compatibility: { platforms: ['win32', 'darwin', 'linux'], runtimes: { node: '>=22.0.0' } },
  };
  await writeFile(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  await mkdir(resolve(destination, '..'), { recursive: true });
  await zipDirectory(staging, destination);
  return { destination, manifest };
}

// CLI: node scripts/bundle-mcp.mjs <out-dir> | --mcpb <file>
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [flag, target] = process.argv.slice(2);
  if (flag === '--mcpb') { const { destination } = await buildMcpb(resolve(target || join(root, 'dist', 'plumbcheck.mcpb'))); console.log(`Built ${destination}`); }
  else { const { out } = await bundleRuntime(flag || join(root, 'dist', 'mcp-runtime')); console.log(`Bundled the MCP runtime into ${out}`); }
}
