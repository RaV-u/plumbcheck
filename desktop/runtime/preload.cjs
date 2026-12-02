const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('plumbcheckDesktop', Object.freeze({
  createMcpSetup: (contractText, caseName) => ipcRenderer.invoke('plumbcheck:create-mcp-setup', { contractText, caseName }),
  assistantSetup: () => ipcRenderer.invoke('plumbcheck:assistant-setup'),
  installExtension: () => ipcRenderer.invoke('plumbcheck:install-extension'),
  showExtension: () => ipcRenderer.invoke('plumbcheck:show-extension'),
  connectClaudeConfig: () => ipcRenderer.invoke('plumbcheck:connect-claude-config'),
  copyText: value => ipcRenderer.invoke('plumbcheck:copy-text', String(value)),
  updateStatus: () => ipcRenderer.invoke('plumbcheck:updates-status'),
  setUpdateChecks: enabled => ipcRenderer.invoke('plumbcheck:updates-set-enabled', enabled === true),
}));
