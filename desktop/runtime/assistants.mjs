import { readFile, writeFile, copyFile, readdir, unlink, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { replaceFile } from '../../src/replace-file.js';

/** Where Claude Desktop keeps its settings, including the Microsoft Store (MSIX) location. */
export async function claudeDesktopConfigFiles(env = process.env, platform = process.platform) {
  if (platform === 'darwin') return [join(homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')];
  if (platform !== 'win32') return [join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'Claude', 'claude_desktop_config.json')];
  const files = [join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')];
  const packages = join(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Packages');
  try { for (const name of await readdir(packages)) if (/^Claude_/i.test(name)) files.push(join(packages, name, 'LocalCache', 'Roaming', 'Claude', 'claude_desktop_config.json')); } catch { /* no Store install */ }
  return files;
}

/** The stdio entry every client runs: the bundled Node.js and control server of this install. */
export const controlEntry = (runtime, bridgeFile) => ({ command: join(runtime, process.platform === 'win32' ? 'node.exe' : 'node'), args: [join(runtime, 'bin', 'plumbcheck-control.js'), '--connect', bridgeFile] });

/** Copyable setup for each client, with this install's absolute paths. */
export function connectionSnippets(entry) {
  const quote = value => `"${value.replace(/"/g, '\\"')}"`;
  return {
    claudeCode: `claude mcp add plumbcheck --scope user -- ${[entry.command, ...entry.args].map(quote).join(' ')}`,
    cursor: { file: '~/.cursor/mcp.json', json: JSON.stringify({ mcpServers: { plumbcheck: entry } }, null, 2) },
    windsurf: { file: '~/.codeium/windsurf/mcp_config.json', json: JSON.stringify({ mcpServers: { plumbcheck: entry } }, null, 2) },
    vscode: { file: '.vscode/mcp.json (or the MCP: Open User Configuration command)', json: JSON.stringify({ servers: { plumbcheck: { type: 'stdio', ...entry } } }, null, 2) },
    other: { file: 'your client’s MCP configuration', json: JSON.stringify({ mcpServers: { plumbcheck: entry } }, null, 2) },
  };
}

/**
 * Add or replace mcpServers.plumbcheck in a client's JSON settings and touch nothing else.
 * Refuses a file that is not valid JSON (Claude itself would not start with it), keeps a
 * timestamped backup, checks the new text parses back, then swaps it in atomically.
 */
export async function mergeMcpServer(file, entry, { name = 'plumbcheck', now = new Date() } = {}) {
  let text = null;
  try { text = await readFile(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  let config = {};
  if (text !== null && text.trim()) {
    try { config = JSON.parse(text.replace(/^﻿/, '')); }
    catch { throw new Error(`${file} is not valid JSON, so it was left unchanged. Fix it (or let Claude recreate it), then try again.`); }
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error(`${file} does not contain a JSON object, so it was left unchanged.`);
  if (config.mcpServers !== undefined && (!config.mcpServers || typeof config.mcpServers !== 'object' || Array.isArray(config.mcpServers))) throw new Error(`"mcpServers" in ${file} is not an object, so the file was left unchanged.`);
  const next = { ...config, mcpServers: { ...(config.mcpServers || {}), [name]: entry } };
  const output = JSON.stringify(next, null, 2) + '\n';
  if (JSON.stringify(JSON.parse(output)) !== JSON.stringify(next)) throw new Error('The updated settings did not round-trip; nothing was written.');
  await mkdir(dirname(file), { recursive: true });
  let backup = null;
  if (text !== null) {
    backup = `${file}.plumbcheck-backup-${now.toISOString().replace(/[:.]/g, '-')}`;
    await copyFile(file, backup);
  }
  const temporary = `${file}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, output, { flag: 'wx' }); await replaceFile(temporary, file); }
  finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  return { file, backup, replaced: Boolean(config.mcpServers && Object.hasOwn(config.mcpServers, name)) };
}

/** Is PlumbCheck already listed in this settings file? (Unreadable files count as no.) */
export async function hasMcpServer(file, name = 'plumbcheck') {
  try { return Boolean(JSON.parse((await readFile(file, 'utf8')).replace(/^﻿/, ''))?.mcpServers?.[name]); } catch { return false; }
}
