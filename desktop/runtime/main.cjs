const { app, BrowserWindow, dialog, ipcMain, Menu, shell, safeStorage, net, clipboard } = require('electron');
const path = require('node:path');
const { writeFile, access } = require('node:fs/promises');
const os = require('node:os');

const args = process.argv.slice(app.isPackaged ? 1 : 2);
let window, server, origin, creatingSetup = false;
let quitting = false;
app.setPath('userData', path.join(app.getPath('appData'), 'PlumbCheck'));

function external(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password &&
      ((parsed.hostname === 'plumbnote.com' && parsed.pathname === '/') ||
       (parsed.hostname === 'github.com' && ['/plumbnote/plumbcheck'].some(base => parsed.pathname === base || parsed.pathname.startsWith(base + '/'))));
  } catch { return false; }
}

async function start() {
  await app.whenReady();
  const { startStudio } = await import('../../src/studio.js');
  const { makeMcpSetup, readDesktopContract } = await import('./config.mjs');
  const { createVault } = require('./vault.cjs');
  const { createUpdateChecker } = require('./updates.cjs');
  const directory = app.getPath('userData');
  const updates = createUpdateChecker({ fetch: (url, options) => net.fetch(url, { ...options, credentials: 'omit' }), settingsFile: path.join(directory, 'settings.json'), currentVersion: app.getVersion() });
  // Same folder as bridge.json and `plumbcheck studio`; a workspace from older CLI builds is copied in once.
  server = await startStudio({ port: 0, workspaceDirectory: directory, vault: await createVault(directory, safeStorage), fetch: (url, options) => net.fetch(url, { ...options, credentials: 'omit' }), adoptWorkspace: path.join(os.homedir(), '.plumbcheck'), log: line => console.log(line) });
  // Lets the assistant connection's plumbcheck_start_app find this install, wherever it was installed.
  if (app.isPackaged) await writeFile(path.join(directory, 'app.json'), JSON.stringify({ executable: process.execPath, version: app.getVersion() }, null, 2)).catch(() => {});
  const { claudeDesktopConfigFiles, controlEntry, connectionSnippets, mergeMcpServer, hasMcpServer } = await import('./assistants.mjs');
  const runtime = path.join(app.isPackaged ? process.resourcesPath : path.dirname(app.getAppPath()), 'mcp-runtime');
  const entry = controlEntry(runtime, path.join(directory, 'bridge.json'));
  const mcpb = path.join(runtime, 'plumbcheck.mcpb');
  origin = `http://127.0.0.1:${server.address().port}`;
  window = new BrowserWindow({
    title: 'PlumbCheck', width: 1320, height: 940, minWidth: 420, minHeight: 620,
    show: false, backgroundColor: '#f4f1e9', icon: path.join(__dirname, '../assets/icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false,
      contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false,
      devTools: !app.isPackaged, partition: 'plumbcheck-local' },
  });
  const session = window.webContents.session;
  session.webRequest.onBeforeSendHeaders((details, callback) => {
    const requestHeaders = { ...details.requestHeaders };
    const url = new URL(details.url);
    if (url.origin === origin && url.pathname.startsWith('/api/')) {
      for (const key of Object.keys(requestHeaders)) if (key.toLowerCase() === 'authorization') delete requestHeaders[key];
      requestHeaders.Authorization = `Bearer ${server.workspaceToken}`;
    }
    callback({ requestHeaders });
  });
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  session.webRequest.onBeforeRequest((details, callback) => {
    let allowed = false;
    try { allowed = new URL(details.url).origin === origin; } catch { /* Deny malformed destinations. */ }
    callback({ cancel: !allowed });
  });
  session.on('will-download', (_event, item) => item.setSaveDialogOptions({ title: 'Save PlumbCheck JSON', defaultPath: path.join(app.getPath('downloads'), item.getFilename()) }));
  window.webContents.setWindowOpenHandler(({ url }) => { if (external(url)) shell.openExternal(url); return { action: 'deny' }; });
  window.webContents.on('will-navigate', (event, url) => { if (url !== `${origin}/`) { event.preventDefault(); if (external(url)) shell.openExternal(url); } });
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  // The page may carry an in-page fragment (the skip link sets #main), so compare the URL without it.
  const pageURL = url => { try { const u = new URL(url); u.hash = ''; return u.href; } catch { return null; } };
  const trusted = event => event.sender === window?.webContents && event.senderFrame === window.webContents.mainFrame && pageURL(event.senderFrame.url) === `${origin}/`;
  ipcMain.handle('plumbcheck:updates-status', event => { if (!trusted(event)) throw new Error('Invalid update request.'); return updates.status(); });
  ipcMain.handle('plumbcheck:updates-set-enabled', (event, enabled) => { if (!trusted(event)) throw new Error('Invalid update request.'); return updates.setEnabled(enabled); });
  ipcMain.handle('plumbcheck:assistant-setup', async event => {
    if (!trusted(event)) throw new Error('Invalid setup request.');
    const configs = await claudeDesktopConfigFiles();
    const claudeConfigs = await Promise.all(configs.map(async file => ({ file, exists: await access(file).then(() => true, () => false), connected: await hasMcpServer(file) })));
    return {
      status: { bridgeLive: Boolean(server.control) && await access(server.bridgeFile).then(() => true, () => false), workspace: directory, connectionStartedAt: server.control?.startedAt ?? null, lastAssistantCall: server.control?.lastCall() ?? null },
      claudeDesktop: { extensionAvailable: await access(mcpb).then(() => true, () => false), configs: claudeConfigs },
      entry, snippets: connectionSnippets(entry),
    };
  });
  ipcMain.handle('plumbcheck:install-extension', async event => {
    if (!trusted(event)) throw new Error('Invalid setup request.');
    // Opening the .mcpb hands it to Claude Desktop, which shows its own install dialog.
    const error = await shell.openPath(mcpb);
    if (error) throw new Error(`Could not open the extension (${error}). Is Claude Desktop installed? You can also drag ${mcpb} into Claude's Settings → Extensions.`);
    return { opened: mcpb };
  });
  // Fallback when Windows has no app registered for .mcpb: show the file so it can be dragged into Claude's Settings → Extensions.
  ipcMain.handle('plumbcheck:show-extension', event => {
    if (!trusted(event)) throw new Error('Invalid setup request.');
    shell.showItemInFolder(mcpb); return { shown: mcpb };
  });
  ipcMain.handle('plumbcheck:connect-claude-config', async event => {
    if (!trusted(event)) throw new Error('Invalid setup request.');
    const configs = await claudeDesktopConfigFiles();
    const existing = [];
    for (const file of configs) if (await access(file).then(() => true, () => false)) existing.push(file);
    // Write every Claude install that exists (normally one); with none yet, create the standard file.
    const results = [];
    for (const file of existing.length ? existing : [configs[0]]) results.push(await mergeMcpServer(file, entry));
    return { results, restart: 'Restart Claude Desktop (quit it from the tray icon, then open it) to load PlumbCheck.' };
  });
  ipcMain.handle('plumbcheck:copy-text', (event, value) => {
    if (!trusted(event) || typeof value !== 'string' || value.length > 20000) throw new Error('Invalid copy request.');
    clipboard.writeText(value); return true;
  });
  ipcMain.handle('plumbcheck:create-mcp-setup', async (event, request) => {
    if (!trusted(event)) throw new Error('Invalid setup request.');
    if (creatingSetup) throw new Error('Finish the current save dialog first.');
    const suite = readDesktopContract(request?.contractText);
    if (typeof request?.caseName !== 'string' || !suite.cases.some(c => c.name === request.caseName)) throw new Error('Choose a case from this contract.');
    creatingSetup = true;
    try {
      const selected = await dialog.showSaveDialog(window, {
        title: 'Save the contract used by your MCP agent', buttonLabel: 'Save contract',
        defaultPath: path.join(app.getPath('documents'), 'plumbcheck-contract.json'),
        filters: [{ name: 'PlumbCheck JSON contract', extensions: ['json'] }],
      });
      if (selected.canceled || !selected.filePath) return { canceled: true };
      const reportPath = path.join(path.dirname(selected.filePath), 'plumbcheck-reports', `${path.basename(selected.filePath, '.json')}-${Date.now()}`);
      const setup = makeMcpSetup(suite, request.caseName, {
        executable: path.join(app.isPackaged ? process.resourcesPath : path.dirname(app.getAppPath()), 'mcp-runtime', 'node.exe'),
        runnerScript: path.join(app.isPackaged ? process.resourcesPath : path.dirname(app.getAppPath()), 'mcp-runtime', 'bin', 'plumbcheck-mcp.js'),
        contractPath: selected.filePath, reportPath,
      });
      await writeFile(selected.filePath, JSON.stringify(suite, null, 2) + '\n');
      return setup;
    } finally { creatingSetup = false; }
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [{ role: 'quit' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
    { label: 'Help', submenu: [{ label: 'About PlumbCheck', click: () => dialog.showMessageBox(window, { type: 'info', title: 'PlumbCheck', message: `PlumbCheck ${app.getVersion()}`, detail: 'By Plumbnote · MIT licensed\nLocal tool-call regression testing. Replay covers intercepted calls; it is not a sandbox for agent code.\nIncludes Electron and Chromium; their license notices ship with the application.' }) }, { label: 'Source and documentation', click: () => shell.openExternal('https://github.com/plumbnote/plumbcheck') }] },
  ]));
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => { window = null; app.quit(); });
  await window.loadURL(`${origin}/`);
}

if (args[0] === '--mcp') { process.stderr.write('Use the MCP configuration generated in the app; it points to the bundled console helper.\n'); app.exit(2); }
else if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.focus(); } });
  app.on('before-quit', event => {
    if (server && !quitting) { event.preventDefault(); quitting = true; server.shutdown().finally(() => app.quit()); }
  });
  app.on('window-all-closed', () => app.quit());
  start().catch(error => { dialog.showErrorBox('PlumbCheck could not start', error.message); app.quit(); });
}
