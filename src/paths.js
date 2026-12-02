import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { copyFile, readFile, constants } from 'node:fs/promises';

/**
 * The one workspace every PlumbCheck surface shares: the desktop app (Electron userData),
 * `plumbcheck studio` and the assistant connection. PLUMBCHECK_HOME overrides it.
 */
export function defaultWorkspaceDirectory(env = process.env, platform = process.platform) {
  if (env.PLUMBCHECK_HOME) return resolve(env.PLUMBCHECK_HOME);
  if (platform === 'win32') return join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'PlumbCheck');
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'PlumbCheck');
  return join(homedir(), '.plumbcheck');
}

export const defaultBridgeFile = (env = process.env, platform = process.platform) => env.PLUMBCHECK_BRIDGE || join(defaultWorkspaceDirectory(env, platform), 'bridge.json');

/** Builds before 1.3 kept the `plumbcheck studio` workspace here on every platform. */
export const legacyWorkspaceDirectory = () => join(homedir(), '.plumbcheck');

/** Projects in a workspace folder: null when it has no workspace.json, -1 when it exists but cannot be read or parsed. */
async function projectCount(directory) {
  let raw;
  try { raw = await readFile(join(directory, 'workspace.json'), 'utf8'); }
  catch (error) { return error.code === 'ENOENT' ? null : -1; }
  try { const state = JSON.parse(raw); return Array.isArray(state.projects) ? state.projects.length : 0; } catch { return -1; }
}

/**
 * One-time adoption: if `directory` has no workspace yet and the legacy one has projects,
 * copy it over (the original stays as a backup). Returns what happened, for logging.
 */
export async function adoptLegacyWorkspace(directory, legacy = legacyWorkspaceDirectory()) {
  if (resolve(directory) === resolve(legacy)) return { adopted: false };
  if (await projectCount(directory) !== null) return { adopted: false };
  if (!(await projectCount(legacy) > 0)) return { adopted: false };
  // COPYFILE_EXCL: if another process created a workspace meanwhile, it wins.
  try { await copyFile(join(legacy, 'workspace.json'), join(directory, 'workspace.json'), constants.COPYFILE_EXCL); }
  catch (error) { if (error.code === 'EEXIST') return { adopted: false }; throw error; }
  return { adopted: true, from: legacy };
}

/** Other workspaces that still hold projects, so a status report can explain "where did my projects go". */
export async function otherWorkspaces(directory, candidates = [legacyWorkspaceDirectory()], openIds = []) {
  const found = [];
  for (const path of candidates) {
    if (resolve(path) === resolve(directory)) continue;
    let ids;
    try { ids = JSON.parse(await readFile(join(path, 'workspace.json'), 'utf8')).projects.map(p => p.id); } catch { continue; }
    // Already copied in (every project is open here): nothing is missing.
    const unseen = ids.filter(id => !openIds.includes(id));
    if (unseen.length) found.push({ path, projects: ids.length, notOpen: unseen.length });
  }
  return found;
}
