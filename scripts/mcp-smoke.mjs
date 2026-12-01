// Dependency-free checks for a built MCP runtime: a stdio handshake, a ZIP reader and an .mcpb check.
// Kept apart from bundle-mcp.mjs (which needs esbuild) so release and upgrade checks run without node_modules.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, resolve, sep } from 'node:path';
import { inflateRawSync } from 'node:zlib';

/**
 * Start `<node> <entry>` over stdio, send initialize and tools/list, and resolve with the
 * server info and tool names. Fails on a crash, stderr-only output, or a 20 s timeout.
 */
export function smokeTest(entry, { node = process.execPath, args = [], cwd, timeoutMs = 20000 } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(node, [entry, ...args], { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '', stderr = '', settled = false;
    // Settle only after the process is gone: Windows keeps its folder locked until then.
    const finish = (error, value) => {
      if (settled) return; settled = true; clearTimeout(timer);
      const done = () => (error ? reject(error) : resolvePromise(value));
      if (child.exitCode !== null || child.signalCode !== null) return done();
      child.once('exit', done); child.kill();
    };
    const timer = setTimeout(() => finish(new Error(`No MCP answer within ${timeoutMs} ms. stderr: ${stderr.trim()}`)), timeoutMs);
    const send = message => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    let info;
    child.stdout.on('data', chunk => {
      stdout += chunk;
      for (let at; (at = stdout.indexOf('\n')) >= 0;) {
        const line = stdout.slice(0, at); stdout = stdout.slice(at + 1);
        let message;
        try { message = JSON.parse(line); } catch { return finish(new Error(`Non-JSON on stdout (stdout is reserved for JSON-RPC): ${line.slice(0, 200)}`)); }
        if (message.error) return finish(new Error(`MCP error: ${message.error.message}`));
        if (message.id === 1) { info = message.result.serverInfo; send({ method: 'notifications/initialized' }); send({ id: 2, method: 'tools/list' }); }
        if (message.id === 2) finish(null, { serverInfo: info, tools: message.result.tools.map(t => t.name) });
      }
    });
    child.stderr.on('data', chunk => { stderr += chunk; });
    // A server that exits after initialize makes the next write fail with EPIPE; report that through exit, don't crash.
    child.stdin.on('error', () => {});
    child.once('error', finish);
    child.once('exit', code => finish(new Error(`The server exited (code ${code}) before answering. stderr: ${stderr.trim()}`)));
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'plumbcheck-release-check', version: '1' } } });
  });
}

/** Read a ZIP written by zipDirectory (or any deflate/store ZIP without zip64) into a folder. */
export async function unzip(file, destination) {
  const zip = await readFile(file);
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error('Not a ZIP archive.');
  let at = zip.readUInt32LE(end + 16);
  const names = [];
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    const method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20), nameLength = zip.readUInt16LE(at + 28), local = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    const target = resolve(destination, name);
    if (!target.startsWith(resolve(destination) + sep)) throw new Error(`Unsafe path in archive: ${name}`);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28), body = zip.subarray(start, start + size);
    await mkdir(resolve(target, '..'), { recursive: true });
    await writeFile(target, method === 8 ? inflateRawSync(body) : body);
    names.push(name);
  }
  return names;
}

/** Checks an .mcpb the way an installer would: manifest fields, entry point, then a live stdio handshake. */
export async function checkMcpb(file, scratch) {
  await rm(scratch, { recursive: true, force: true });
  const names = await unzip(file, scratch);
  const manifest = JSON.parse(await readFile(join(scratch, 'manifest.json'), 'utf8'));
  for (const key of ['manifest_version', 'name', 'version', 'description', 'author', 'server']) if (!manifest[key]) throw new Error(`manifest.json is missing ${key}.`);
  if (manifest.server.type !== 'node' || !names.includes(manifest.server.entry_point)) throw new Error('manifest.json server.entry_point is not in the archive.');
  if (manifest.user_config) throw new Error('The extension must not ask for user configuration.');
  if (names.some(name => name.includes('node_modules/'))) throw new Error('The extension must not depend on node_modules.');
  const args = manifest.server.mcp_config.args.map(a => a.replace('${__dirname}', scratch));
  const result = await smokeTest(args[0], { args: args.slice(1), cwd: scratch });
  const expected = manifest.tools.map(t => t.name).sort();
  if (JSON.stringify(result.tools.sort()) !== JSON.stringify(expected)) throw new Error(`Tools differ from the manifest: ${result.tools.join(', ')}`);
  return { manifest, ...result };
}

