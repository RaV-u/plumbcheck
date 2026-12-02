import { cp, mkdir, readFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { bundleRuntime, buildMcpb } from './bundle-mcp.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const source = resolve(root, 'plugins/plumbcheck');
const out = resolve(root, 'dist/plugin/plumbcheck');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp(source, out, { recursive: true });
// Same self-contained bundle as the Windows app and the Claude extension (server/bin/plumbcheck-control.js).
await bundleRuntime(resolve(out, 'server'));
await cp(resolve(root, 'LICENSE'), resolve(out, 'LICENSE'));
await cp(resolve(out, 'server/THIRD_PARTY_NOTICES.txt'), resolve(out, 'THIRD_PARTY_NOTICES.txt'));
const manifest = JSON.parse(await readFile(resolve(out, 'plugin.json'), 'utf8'));
if (manifest.name !== 'plumbcheck' || manifest.extensions['com.openai'].interface.shortDescription.length > 30) throw new Error('Invalid plugin identity or listing.');
const { destination } = await buildMcpb(resolve(root, 'dist/plumbcheck.mcpb'));
console.log(`Built the self-contained local plugin in dist/plugin/plumbcheck (requires Node.js 22+) and the Claude Desktop Extension ${destination} (double-click to install).`);
