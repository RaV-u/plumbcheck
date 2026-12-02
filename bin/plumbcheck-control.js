#!/usr/bin/env node
// stdout carries JSON-RPC only; every human-readable line goes to stderr.
async function startControl() {
  let modules;
  try {
    // Dynamic imports, so a broken install reports itself instead of crashing before the handshake.
    modules = await Promise.all([import('@modelcontextprotocol/sdk/server/stdio.js'), import('../src/control.js'), import('../src/paths.js')]);
  } catch (error) {
    const missing = /Cannot find (?:package|module) '([^']+)'/.exec(error?.message || '')?.[1];
    process.stderr.write(`PlumbCheck MCP runtime is incomplete${missing ? ` (missing ${missing})` : ''}. Reinstall PlumbCheck.\n`);
    process.exitCode = 3; return;
  }
  const [{ StdioServerTransport }, { createControlServer, createBridgeRelay }, { defaultBridgeFile }] = modules;
  try {
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 2 || args[0] !== '--connect')) throw new Error('Usage: plumbcheck-control [--connect <PlumbCheck bridge.json>]');
    const bridgeFile = args[1] || defaultBridgeFile();
    const server = createControlServer(createBridgeRelay(bridgeFile), { bridgeFile });
    await server.connect(new StdioServerTransport());
  } catch (error) {
    process.stderr.write(`PlumbCheck control could not start: ${error.message}\n`);
    process.exitCode = 2;
  }
}
startControl();
