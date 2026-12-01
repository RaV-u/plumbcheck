import { mkdir, writeFile, access } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { WorkspaceError } from './workspace.js';
import { checkContract } from './validation.js';
import { runSuite } from './runner.js';
import { redact } from './redact.js';
import { explain } from './explain.js';
import { createDiffTools } from './diff.js';
import { toHtml, toJUnit } from './report.js';
import { version } from './version.js';

const fail = (message, status = 400) => { throw new WorkspaceError(message, status); };
const diff = createDiffTools(redact);
/** Plain-language failures for one report case, with masked expected/actual differences. */
export function explainCase(c) {
  return {
    name: c.name, passed: c.passed,
    failures: (c.failures || []).map(failure => {
      const detail = diff.forFailure(c, failure);
      return { code: failure.code, message: failure.message, ...(explain(failure.code) || {}), ...(Number.isInteger(failure.call) ? { call: failure.call, tool: c.events?.[failure.call]?.tool } : {}), ...(detail?.changes?.length ? { differences: detail.changes } : {}) };
    }),
  };
}

const projectSummary = ({ contract, history, ...p }) => ({ ...p, cases: contract.cases.length, revisions: [...(history || []).map(h => h.revision), p.revision] });

/**
 * App-side handler for the assistant connection (POST /api/control). Every tool here
 * works on saved workspace data only: no shell, no model spending, no credentials.
 */
export function createControlHost(workspace, { directory, startedAt, sync, otherWorkspaces = async () => [] }) {
  // Credential-like keys (token, apiKey, password…) are masked like every other evidence path.
  const masked = value => redact(value);
  const state = { lastCall: null };
  const runsFor = args => {
    let runs = workspace.summary().runs;
    if (args.projectId) runs = runs.filter(r => r.projectId === args.projectId);
    if (args.status) runs = runs.filter(r => r.status === args.status);
    if (args.since) { const since = Date.parse(args.since); if (Number.isNaN(since)) fail('since must be an ISO date.'); runs = runs.filter(r => Date.parse(r.createdAt) >= since); }
    return runs;
  };
  const tools = {
    async plumbcheck_status() {
      const summary = workspace.summary();
      const others = await otherWorkspaces(summary.projects.map(p => p.id));
      return { running: true, version, workspace: directory, projects: summary.projects.length, runs: summary.runs.length,
        activeRuns: summary.runs.filter(r => ['queued', 'running'].includes(r.status)).length,
        connectionStartedAt: startedAt, lastAssistantCall: state.lastCall,
        modelConnections: summary.connections.map(c => ({ name: c.name, provider: c.provider, model: c.model })),
        ...(others.length ? { otherWorkspaces: others, note: 'Other PlumbCheck workspaces with projects exist; they are not open. Set PLUMBCHECK_HOME to open one.' } : {}) };
    },
    // summary() first: it refuses to answer while workspace storage is failing.
    plumbcheck_list_projects: () => { workspace.summary(); return { projects: structuredClone(workspace.state.projects.map(projectSummary)) }; },
    plumbcheck_validate_contract: args => checkContract(args.contract, args.mode),
    plumbcheck_get_project(args) {
      const p = workspace.project(args.projectId);
      if (args.revision === undefined || args.revision === p.revision) { const { history, ...current } = p; return masked({ ...current, revisions: projectSummary(p).revisions }); }
      const old = (p.history || []).find(h => h.revision === args.revision) ?? fail(`Revision ${args.revision} is not kept. Available: ${projectSummary(p).revisions.join(', ')}.`, 404);
      return masked({ id: p.id, ...old, current: false, revisions: projectSummary(p).revisions });
    },
    async plumbcheck_save_project(args) {
      const checked = checkContract(args.contract);
      if (!checked.valid) return { saved: false, ...checked };
      if (args.projectId && args.expectedRevision === undefined) fail('Updating a project needs expectedRevision (its current revision), so a newer edit is never overwritten.');
      if (!args.projectId && args.expectedRevision !== undefined) fail('expectedRevision is only for updates; omit it to create a project.');
      const current = args.projectId ? workspace.project(args.projectId) : null;
      const saved = await workspace.saveProject({ id: args.projectId, revision: args.expectedRevision, name: args.name ?? current?.name ?? args.contract.name, task: args.task ?? current?.task, contract: args.contract });
      return { saved: true, projectId: saved.id, revision: saved.revision, mode: checked.mode };
    },
    async plumbcheck_delete_project(args) {
      const p = workspace.project(args.projectId);
      if (args.confirm !== true || args.name !== p.name) fail(`To delete, repeat the exact project name ("${p.name}") in name and set confirm to true.`);
      await workspace.remove('projects', p.id);
      return { deleted: true, projectId: p.id, name: p.name, runsKept: workspace.summary().runs.filter(r => r.projectId === p.id).length };
    },
    plumbcheck_run_suite: ({ projectId, revision, idempotencyKey }) => workspace.startRun({ projectId, revision, idempotencyKey, mode: 'fixture' }),
    plumbcheck_get_run: args => workspace.run(args.runId),
    plumbcheck_cancel_run: args => workspace.cancel(args.runId),
    plumbcheck_compare_runs: args => workspace.compare(args.left, args.right),
    plumbcheck_list_runs(args) {
      const runs = runsFor(args), offset = args.offset ?? 0, limit = args.limit ?? 20;
      const page = runs.slice(offset, offset + limit).map(({ limits, fingerprint, idempotencyKey, ...r }) => r);
      return { runs: page, total: runs.length, ...(offset + limit < runs.length ? { nextOffset: offset + limit } : {}) };
    },
    plumbcheck_explain_run(args) {
      const run = workspace.run(args.runId);
      if (!run.report) return { runId: run.id, status: run.status, ...(run.error ? { error: run.error } : {}), explanation: ['queued', 'running'].includes(run.status) ? 'The run has not finished. Call plumbcheck_wait_for_run first.' : 'This run produced no report.' };
      const cases = run.report.cases.map(explainCase);
      const failed = cases.filter(c => !c.passed);
      return { runId: run.id, status: run.status, projectId: run.projectId, revision: run.revision, summary: run.report.summary,
        explanation: failed.length ? `${failed.length} of ${cases.length} case(s) failed.` : `All ${cases.length} case(s) passed.`, failedCases: failed };
    },
    async plumbcheck_export_report(args) {
      const run = workspace.run(args.runId);
      if (!run.report) fail('This run has no report yet. Wait for it to finish first.', 409);
      if (!isAbsolute(args.directory)) fail('directory must be an absolute folder path.');
      // Never a network share: writing there would send the report (and, on Windows, the user's NTLM credentials) to another machine.
      if (/^[\\/]{2}/.test(args.directory)) fail('directory must be a local folder, not a network path.');
      await mkdir(args.directory, { recursive: true });
      const base = `plumbcheck-${run.projectName.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 40)}-r${run.revision ?? 'x'}-${run.id.slice(0, 8)}`;
      const files = [...new Set(args.formats ?? ['html', 'json', 'junit'])].map(format => ({ format, path: join(args.directory, `${base}.${{ html: 'html', json: 'json', junit: 'junit.xml' }[format]}`) }));
      // Never overwrite, and check every name first so a refused export writes nothing.
      for (const { path } of files) if (await access(path).then(() => true, () => false)) fail(`${path} already exists; nothing was written.`, 409);
      for (const { format, path } of files) {
        const body = format === 'html' ? await toHtml(run.report) : format === 'json' ? JSON.stringify(run.report, null, 2) + '\n' : toJUnit(run.report);
        try { await writeFile(path, body, { flag: 'wx' }); } catch (error) { if (error.code === 'EEXIST') fail(`${path} already exists; it was not replaced.`, 409); throw error; }
      }
      return { runId: run.id, files };
    },
    async plumbcheck_replay(args) {
      const p = workspace.project(args.projectId);
      const original = p.contract.cases.find(c => c.name === args.caseName) ?? fail(`No case named "${args.caseName}". Cases: ${p.contract.cases.map(c => c.name).join(', ')}.`, 404);
      const { input, expect, ...rest } = original;
      const { output, ...plannedExpect } = expect || {};
      // Result assertions about calls that were not replayed cannot run; the missing calls already fail as UNUSED_FIXTURES.
      if (plannedExpect.results) plannedExpect.results = plannedExpect.results.filter(r => r.call < args.calls.length);
      const report = redact(await runSuite({ ...p.contract, cases: [{ ...rest, calls: args.calls, ...(expect ? { expect: plannedExpect } : {}) }] }));
      const [c] = report.cases;
      return { projectId: p.id, revision: p.revision, caseName: c.name, passed: c.passed,
        events: c.events.map(e => ({ index: e.index, tool: e.tool, status: e.status, ...(e.code ? { code: e.code } : {}) })),
        failures: explainCase(c).failures };
    },
    plumbcheck_sync_list: () => sync.list().then(snapshots => ({ snapshots })),
    plumbcheck_sync_upload: args => sync.upload(args),
  };
  return {
    startedAt,
    lastCall: () => state.lastCall,
    async call(tool, args = {}) {
      if (!Object.hasOwn(tools, tool)) fail('Unknown control tool.', 404);
      state.lastCall = { tool, at: new Date().toISOString() };
      return tools[tool](args);
    },
  };
}
