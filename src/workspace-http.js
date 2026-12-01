import { randomBytes, timingSafeEqual } from 'node:crypto';
import { writeFile, unlink, mkdir } from 'node:fs/promises';
import { replaceFile } from './replace-file.js';
import { join } from 'node:path';
import { Workspace, WorkspaceError, connectionConfig } from './workspace.js';
import { runModelProject, discoverModels } from './model-agent.js';
import { validateSuite } from './validation.js';
import { syncRequest, syncURL } from './sync-client.js';
import { createControlHost } from './control-host.js';
import { adoptLegacyWorkspace, otherWorkspaces } from './paths.js';

export async function jsonBody(req, limit = 1_200_000) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new WorkspaceError('Use application/json.', 415);
  const chunks = []; let bytes = 0;
  for await (const chunk of req) { bytes += chunk.length; if (bytes > limit) throw new WorkspaceError('Request is too large.', 413); chunks.push(chunk); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/**
 * options.adopt: a legacy workspace folder to copy in once when `directory` has none yet
 * (only the app's default location should pass it). options.log receives one line naming the opened workspace.
 */
export async function workspaceService(directory, options = {}) {
  if (options.adopt) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const adopted = await adoptLegacyWorkspace(directory, options.adopt);
    if (adopted.adopted) options.log?.(`PlumbCheck copied the existing workspace from ${adopted.from} (the original was left in place).`);
  }
  const workspace = await Workspace.open(directory, { ...options, modelRunner: options.modelRunner || (args => runModelProject({ ...args, fetch: options.fetch })) });
  options.log?.(`PlumbCheck workspace: ${workspace.directory}`);
  const token = randomBytes(32).toString('hex');
  const descriptorPath = join(directory, 'bridge.json');
  const startedAt = new Date().toISOString();
  const syncSettings = async () => {
    const raw = await workspace.vault.get('sync');
    if (!raw) throw new WorkspaceError('Pair this device with a relay first.');
    return { ...JSON.parse(raw), fetch: options.fetch };
  };
  const sync = {
    async list() { const settings = await syncSettings(); return syncRequest(settings.url, '/v1/snapshots', settings); },
    async upload(body) {
      if (body.consent !== true) throw new WorkspaceError('Review and authorize uploading fixture data first.');
      const settings = await syncSettings();
      const { history, ...p } = workspace.project(body.projectId);
      const run = body.includeReport === true ? workspace.state.runs.find(r => r.projectId === p.id && r.report) : undefined;
      const revision = run?.mode === 'imported' ? run.source?.contractRevision : run?.revision;
      const context = revision && run.contractHash ? { contractRevision: revision, contractHash: run.contractHash } : null;
      return syncRequest(settings.url, '/v1/snapshots', { ...settings, method: 'POST', body: { project: p, ...(run ? { report: run.report, ...(context ? { reportContext: context } : {}) } : {}) } });
    },
  };
  const control = createControlHost(workspace, { directory: workspace.directory, startedAt, sync, otherWorkspaces: openIds => options.adopt ? otherWorkspaces(workspace.directory, [options.adopt], openIds) : Promise.resolve([]) });
  const authorized = req => {
    const got = Buffer.from(req.headers.authorization || '');
    const expected = Buffer.from(`Bearer ${token}`);
    return got.length === expected.length && timingSafeEqual(got, expected);
  };
  return {
    workspace, descriptorPath, token, control,
    async listen(port) {
      // Write then rename, so a connection never reads a half-written file.
      const temporary = `${descriptorPath}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify({ version: 1, url: `http://127.0.0.1:${port}`, token, createdAt: startedAt, pid: process.pid }), { mode: 0o600 });
      await replaceFile(temporary, descriptorPath);
    },
    async close() { await workspace.close(); await unlink(descriptorPath).catch(e => { if (e.code !== 'ENOENT') throw e; }); },
    async handle(req, res, json) {
      const url = new URL(req.url, 'http://localhost');
      if (!url.pathname.startsWith('/api/') || ['/api/examples', '/api/run'].includes(url.pathname)) return false;
      if (!authorized(req)) { json(401, { error: 'Open the private application launch link or use an authorized PlumbCheck connection.' }); return true; }
      if (url.pathname.startsWith('/api/sync/')) {
        if (req.method !== 'POST') { json(405, { error: 'Use POST.' }); return true; }
        const body = await jsonBody(req);
        if (url.pathname === '/api/sync/pair') {
          const relay = syncURL(body.url);
          const paired = await syncRequest(relay, '/v1/pair', { fetch: options.fetch, method: 'POST', body: { code: body.code, name: body.name } });
          await workspace.vault.set('sync', JSON.stringify({ url: relay, token: paired.token }));
          json(200, { paired: true, deviceId: paired.deviceId, url: relay }); return true;
        }
        if (url.pathname === '/api/sync/list') { json(200, await sync.list()); return true; }
        if (url.pathname === '/api/sync/upload') { json(200, await sync.upload(body)); return true; }
        const settings = await syncSettings();
        if (url.pathname === '/api/sync/import') {
          if (!/^[a-f0-9-]{36}$/.test(body.snapshotId)) throw new WorkspaceError('Invalid snapshot ID.');
          const snapshot = await syncRequest(settings.url, `/v1/snapshots/${body.snapshotId}`, settings);
          const imported = await workspace.importSnapshot(snapshot, settings.url);
          json(200, { ...imported, note: imported.reportRestored ? 'Restored the removed imported report without executing it. Local project edits were preserved.' : imported.reused ? 'Already imported. Local edits and saved evidence were preserved.' : `Imported as a new local project.${imported.run ? ' Its report is in History as imported evidence; it was not executed here.' : ''} Existing edits and previous runs were preserved.` }); return true;
        }
        throw new WorkspaceError('Unknown sync action.', 404);
      }
      if (url.pathname === '/api/control') {
        if (!authorized(req)) { json(401, { error: 'The assistant connection is not authorized.' }); return true; }
        if (req.method !== 'POST') { json(405, { error: 'Use POST.' }); return true; }
        const { tool, arguments: args = {} } = await jsonBody(req);
        const result = await control.call(tool, args);
        json(200, result); return true;
      }
      if (url.pathname === '/api/workspace' && req.method === 'GET') { json(200, workspace.summary()); return true; }
      if (url.pathname === '/api/projects' && req.method === 'POST') { json(200, await workspace.saveProject(await jsonBody(req))); return true; }
      if (url.pathname === '/api/discover-models' && req.method === 'POST') {
        const body = await jsonBody(req);
        const c = connectionConfig({ ...body, name: body.name || 'Model discovery', model: body.model || 'model-discovery' });
        const old = body.id ? workspace.state.connections.find(c => c.id === body.id) : null;
        if (body.apiKey !== undefined && (typeof body.apiKey !== 'string' || body.apiKey.length > 4096 || /[\r\n]/.test(body.apiKey))) throw new WorkspaceError('Invalid API key.');
        const key = body.apiKey || (old && old.provider === c.provider && old.baseURL === c.baseURL ? await workspace.vault.get(old.credentialId || old.id) : undefined);
        json(200, await discoverModels(c, key, { fetch: options.fetch })); return true;
      }
      if (url.pathname === '/api/connections' && req.method === 'POST') { json(200, await workspace.saveConnection(await jsonBody(req))); return true; }
      if (url.pathname === '/api/runs' && req.method === 'POST') {
        const body = await jsonBody(req);
        if (body.mode === 'model' && body.modelConsent !== true) throw new WorkspaceError('Authorize sending this scenario to the selected model before running.', 403);
        json(202, await workspace.startRun(body, { allowModel: true })); return true;
      }
      if (url.pathname === '/api/compare' && req.method === 'POST') { const b = await jsonBody(req); json(200, workspace.compare(b.left, b.right)); return true; }
      const match = url.pathname.match(/^\/api\/(projects|connections|runs)\/([a-f0-9-]{36})(?:\/(cancel|models))?$/);
      if (!match) return false;
      const [, kind, id, action] = match;
      if (req.method === 'DELETE' && !action) { await workspace.remove(kind, id); json(200, { removed: true }); return true; }
      if (req.method === 'GET' && kind === 'projects' && !action) { json(200, workspace.project(id)); return true; }
      if (req.method === 'GET' && kind === 'runs' && !action) { json(200, workspace.run(id)); return true; }
      if (req.method === 'POST' && kind === 'runs' && action === 'cancel') { json(200, await workspace.cancel(id)); return true; }
      if (req.method === 'POST' && kind === 'connections' && action === 'models') {
        const c = workspace.state.connections.find(c => c.id === id);
        if (!c) throw new WorkspaceError('Connection not found.', 404);
        json(200, await discoverModels(c, await workspace.vault.get(c.credentialId || id), { fetch: options.fetch })); return true;
      }
      return false;
    },
  };
}
