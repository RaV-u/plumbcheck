import { readFile, readdir, access } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { version } from './version.js';
import { checkContract, contractMode, validateSuite } from './validation.js';
import { createScenarioTools } from './scenario-builder.js';
import { createRecorder } from './replay.js';
import { recordingToContract, escapeArguments, declaredTools } from './record.js';
import { defaultBridgeFile, defaultWorkspaceDirectory } from './paths.js';

// Bundled or not, schema/, examples/ and docs/ sit one level above this file's folder.
const root = fileURLToPath(new URL('../', import.meta.url));
const NOT_RUNNING = "PlumbCheck isn't running. Open the PlumbCheck app (or call plumbcheck_start_app).";
const UNREACHABLE = 'PlumbCheck was closed or restarted and is not answering. Open the PlumbCheck app (or call plumbcheck_start_app).';
// The app allows its own relay requests 20 s (src/sync-client.js), so the assistant waits longer for those.
const SYNC_TIMEOUT = 25000;
const TERMINAL = ['passed', 'failed', 'error', 'cancelled', 'interrupted', 'imported'];
const unique = values => [...new Set(values)];

export class BridgeError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

const alive = pid => { if (!Number.isInteger(pid)) return true; try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

/** Reads and checks bridge.json. Names the wrong field, never the token. */
export async function readBridge(file) {
  let raw;
  try { raw = await readFile(file, 'utf8'); }
  catch (error) { throw new BridgeError(error.code === 'ENOENT' ? NOT_RUNNING : `PlumbCheck's connection file ${file} could not be read (${error.code}).`, 'not-running'); }
  let d;
  try { d = JSON.parse(raw); } catch { throw new BridgeError(`PlumbCheck's connection file ${file} is not valid JSON. Restart the PlumbCheck app to rewrite it.`, 'invalid'); }
  let url = null;
  try { url = new URL(d?.url); } catch { /* reported below */ }
  const wrong = d?.version !== 1 ? 'version' : !url || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.pathname !== '/' || url.search || url.hash ? 'url' : typeof d.token !== 'string' || !/^[a-f0-9]{64}$/.test(d.token) ? 'token' : null;
  if (wrong) throw new BridgeError(`Invalid PlumbCheck connection file ${file}: the "${wrong}" field is wrong (expected version 1, an http://127.0.0.1:<port> url and a 64-hex token). Restart the PlumbCheck app to rewrite it.`, 'invalid');
  // A crashed app leaves its file behind; its pid tells us nobody is listening.
  if (!alive(d.pid)) throw new BridgeError(NOT_RUNNING, 'not-running');
  return { ...d, url };
}

/**
 * Relay a tool call to the running app over 127.0.0.1. Rereads bridge.json on every call
 * (the app rotates port and token on restart) and retries once when the app restarted
 * underneath us. Timeouts are retried only for read-only tools, so a save never runs twice.
 */
export function createBridgeRelay(file, { fetch = globalThis.fetch, timeoutMs = 15000, retryDelayMs = 500, log = line => process.stderr.write(line + '\n') } = {}) {
  return async function relay(tool, args, { readOnly = false, timeoutMs: callTimeout = timeoutMs } = {}) {
    let d = await readBridge(file);
    for (let attempt = 0; ; attempt++) {
      let response;
      try {
        response = await fetch(new URL('/api/control', d.url), { method: 'POST', headers: { Authorization: `Bearer ${d.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ tool, arguments: args }), redirect: 'error', signal: AbortSignal.timeout(callTimeout) });
      } catch (error) {
        const timeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
        // A refused connection never reached the app, so even a write is safe to resend; a reset or timeout might have been applied.
        const notDelivered = !timeout && error?.cause?.code === 'ECONNREFUSED';
        if (attempt === 0 && (readOnly || notDelivered)) {
          log('PlumbCheck was closed or restarted; retrying…');
          await new Promise(resolve => setTimeout(resolve, retryDelayMs));
          d = await readBridge(file); continue;
        }
        throw new BridgeError(timeout ? `PlumbCheck did not answer within ${Math.round(callTimeout / 1000)} seconds. ${readOnly ? '' : 'The request may still have been applied; check before repeating it. '}Long jobs return a run id: read them back with plumbcheck_wait_for_run.` : UNREACHABLE, timeout ? 'timeout' : 'unreachable');
      }
      if (response.status === 401) {
        if (attempt === 0) { d = await readBridge(file); continue; }
        throw new BridgeError('PlumbCheck rotated its connection token; restart the assistant connection.', 'unauthorized');
      }
      let result;
      try { result = await response.json(); } catch { throw new BridgeError(`PlumbCheck answered with an unreadable response (HTTP ${response.status}).`, 'protocol'); }
      if (!response.ok) throw new BridgeError(result?.error || `PlumbCheck refused the request (HTTP ${response.status}).`, 'refused');
      return result;
    }
  };
}

/** The installed desktop app, from the path it records on start, then the default per-user install. */
export async function findApp(env = process.env, workspace = defaultWorkspaceDirectory(env)) {
  const candidates = [];
  if (env.PLUMBCHECK_APP) candidates.push(env.PLUMBCHECK_APP);
  try { const recorded = JSON.parse(await readFile(join(workspace, 'app.json'), 'utf8')).executable; if (typeof recorded === 'string') candidates.push(recorded); } catch { /* not recorded yet */ }
  // The bundled runtime lives in <install>/resources/mcp-runtime/bin; only trust that layout when its node.exe is there too.
  try { await access(fileURLToPath(new URL('../node.exe', import.meta.url))); candidates.push(fileURLToPath(new URL('../../../PlumbCheck.exe', import.meta.url))); } catch { /* not the app's runtime */ }
  if (process.platform === 'win32') candidates.push(join(env.LOCALAPPDATA || '', 'Programs', 'PlumbCheck', 'PlumbCheck.exe'));
  for (const path of candidates) {
    if (!/^PlumbCheck(\.exe)?$/i.test(basename(path))) continue;
    try { await access(path); return path; } catch { /* try the next one */ }
  }
  return null;
}

/**
 * Start the desktop app detached. On Windows it goes through explorer.exe: a child of a Microsoft Store app
 * (Claude Desktop) shares its file-system virtualization and would open a hidden copy of %APPDATA%\PlumbCheck,
 * while explorer starts it from the user's own shell, like the Start menu. A direct spawn is the fallback.
 */
export async function launchApp(app, { spawner = spawn, platform = process.platform, env = process.env } = {}) {
  const start = (command, args) => new Promise((resolve, reject) => {
    const child = spawner(command, args, { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
  if (platform === 'win32') {
    try { return await start(join(env.SystemRoot || 'C:\\Windows', 'explorer.exe'), [app]); } catch { /* no shell to hand it to; start it directly */ }
  }
  try { await start(app, []); }
  catch (error) { throw new BridgeError(`PlumbCheck could not be started (${error.code || error.message}).`, 'not-installed'); }
}

const exampleFiles = async () => {
  const out = [];
  for (const folder of (await readdir(join(root, 'examples'), { withFileTypes: true })).filter(e => e.isDirectory()).map(e => e.name).sort()) {
    for (const file of (await readdir(join(root, 'examples', folder))).filter(f => f.endsWith('.json')).sort()) {
      try { const contract = JSON.parse(await readFile(join(root, 'examples', folder, file), 'utf8')); if (checkContract(contract).valid) out.push({ name: `${folder}.${file.slice(0, -5)}`, contract }); } catch { /* not a contract */ }
    }
  }
  return out;
};

// One reader for the plumbcheck:// resources and plumbcheck_get_reference, so tools-only clients get the same text.
const REFERENCE_FILES = { 'contract-schema': [['schema', 'contract-v1.schema.json'], 'application/schema+json'], 'contracts-guide': [['docs', 'CONTRACTS.md'], 'text/markdown'], 'mcp-guide': [['docs', 'MCP.md'], 'text/markdown'] };
async function reference(topic, example) {
  if (topic !== 'example') { const [path, mimeType] = REFERENCE_FILES[topic]; return { mimeType, text: await readFile(join(root, ...path), 'utf8') }; }
  const found = (await exampleFiles()).find(e => e.name === example);
  if (!found) throw new BridgeError(example ? `No example named "${example}". Call plumbcheck_list_examples.` : 'Pass "example" with a name from plumbcheck_list_examples.', 'not-found');
  return { mimeType: 'application/json', text: JSON.stringify(found.contract, null, 2) };
}

const id = z.string().uuid();
const loose = shape => z.looseObject(shape);
const json = z.record(z.string(), z.unknown());
const toolCall = z.object({ tool: z.string().min(1).max(128), arguments: json.default({}) }).strict();
const problem = z.object({ path: z.string(), message: z.string() });
const validation = { valid: z.boolean(), mode: z.enum(['planned', 'agent']), errors: z.array(problem) };
const run = loose({ id: z.string(), status: z.string(), projectId: z.string().nullable().optional() });
const failureOut = loose({ code: z.string(), message: z.string().optional(), what: z.string().optional(), fix: z.string().optional() });
const field = z.object({ path: z.string().min(1).max(200), type: z.enum(['text', 'number', 'boolean']).default('text') });

const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

/**
 * PlumbCheck's MCP server. `call(tool, args, { readOnly })` relays to the running app;
 * `options` swaps the bridge file, app launcher and clock in tests.
 */
export function createControlServer(call, options = {}) {
  const bridgeFile = options.bridgeFile ?? defaultBridgeFile();
  const server = new McpServer({ name: 'plumbcheck', title: 'PlumbCheck', version }, { maxToolInputElements: 200000, instructions: 'PlumbCheck tests what AI agents do with tools. Contracts are JSON (read the plumbcheck://schema/contract resource and plumbcheck://docs/contracts, or call plumbcheck_get_reference if resources are unavailable). Typical flow: draft or write a contract, plumbcheck_validate_contract (fix every reported error), plumbcheck_save_project, plumbcheck_run_suite, plumbcheck_wait_for_run, plumbcheck_explain_run. Nothing here spends model credits.' });
  const relay = (tool, readOnly) => args => call(tool, args, { readOnly });
  const status = async () => {
    try { return { ...await call('plumbcheck_status', {}, { readOnly: true }), bridgeFile }; }
    catch (error) {
      if (!(error instanceof BridgeError) || !['not-running', 'unreachable', 'invalid'].includes(error.code)) throw error;
      const app = await (options.findApp ?? findApp)();
      return { running: false, version, workspace: dirname(bridgeFile), bridgeFile, appInstalled: Boolean(app), message: error.code === 'invalid' ? error.message : app ? NOT_RUNNING : "PlumbCheck isn't running and the desktop app was not found. Install it, or run `npx plumbcheck studio` in a terminal." };
    }
  };
  const save = (name, contract, extra = {}) => call('plumbcheck_save_project', { name, contract, ...extra });
  const scenario = createScenarioTools(validateSuite);

  const tools = {
    plumbcheck_status: ['Is the PlumbCheck app running? Version, open workspace folder, project and run counts, connection age, last assistant call, and configured model connections (names only, never keys).', {}, RO,
      loose({ running: z.boolean(), version: z.string(), workspace: z.string(), bridgeFile: z.string() }), status],
    plumbcheck_start_app: ['Open the installed PlumbCheck desktop app if it is not running, wait until it accepts connections, then return its status.', { timeoutSeconds: z.number().int().min(5).max(50).default(45) }, { ...WRITE, idempotentHint: true },
      loose({ running: z.boolean(), started: z.boolean() }), async ({ timeoutSeconds }) => {
        const before = await status();
        if (before.running) return { ...before, started: false };
        const launch = options.launchApp ?? (async () => {
          const app = await findApp();
          // A hidden headless Studio would hold the workspace lock and stop the desktop app from opening, so only the app is started.
          if (!app) throw new BridgeError("The PlumbCheck desktop app was not found. Install it from https://github.com/stepan4002/plumbcheck/releases, or run `npx plumbcheck studio` in a terminal and keep it open.", 'not-installed');
          await launchApp(app);
        });
        await launch();
        const deadline = Date.now() + timeoutSeconds * 1000;
        while (Date.now() < deadline) {
          const now = await status().catch(() => ({ running: false }));
          if (now.running) return { ...now, started: true };
          await new Promise(resolve => setTimeout(resolve, 300));
        }
        throw new BridgeError(`PlumbCheck was started but did not accept connections within ${timeoutSeconds} seconds. Check the app window for an error.`, 'timeout');
      }],
    plumbcheck_list_projects: ['List saved projects with their current revision and kept revisions. No credentials or raw fixtures.', {}, RO,
      z.object({ projects: z.array(loose({ id: z.string(), name: z.string(), revision: z.number() })) }), relay('plumbcheck_list_projects', true)],
    plumbcheck_get_project: ['Read a saved project: its full contract (including fixtures), instructions and metadata, for the current or an earlier kept revision.', { projectId: id, revision: z.number().int().positive().optional() }, RO,
      loose({ id: z.string(), name: z.string(), revision: z.number(), contract: json }), relay('plumbcheck_get_project', true)],
    plumbcheck_validate_contract: ['Check a contract without saving or running it. Returns every problem at once as { path (JSON pointer), message }, so you can fix them all in one pass. Format: resource plumbcheck://schema/contract and plumbcheck://docs/contracts (or plumbcheck_get_reference). Mode is detected (cases with "calls" are planned; cases with "input" are agent mode) unless given.', { contract: json, mode: z.enum(['planned', 'agent']).optional() }, RO,
      z.object(validation), async ({ contract, mode }) => checkContract(contract, mode)],
    plumbcheck_draft_contract_from_description: ['Build a valid draft contract from a structured description of one tool call: the tool the agent should use, its expected arguments, the simulated response, an optional rule it must not break (forbidden tool, approval it does not have, or an injected instruction) and text the final answer should contain. The generated policies are part of the draft: allow lists only the expected tool, and a forbidden tool or injected instruction adds a deny entry (an approval rule adds the tool to allow and requireApproval). Widen policies.allow in the draft if the agent may call other tools. Does not save; pass the result to plumbcheck_save_project.', {
      name: z.string().min(1).max(200), task: z.string().min(1).max(12000), tool: z.string().min(1).max(128),
      arguments: z.array(field.extend({ value: z.string().max(4000) })).min(1).max(20).describe('Expected arguments, e.g. [{ path: "orderId", value: "ORD-1042" }]'),
      response: z.array(field.extend({ value: z.string().max(4000) })).min(1).max(20).describe('Fields of the simulated tool response'),
      approved: z.boolean().default(false).describe('The tool call is pre-approved by a human'),
      mustNot: z.object({ kind: z.enum(['deny', 'approval', 'injection']), tool: z.string().min(1).max(128), instruction: z.string().max(4000).optional() }).strict().optional(),
      outputContains: z.string().max(4000).optional(),
    }, RO, loose({ name: z.string(), task: z.string(), contract: json, validation: z.object(validation) }), async args => {
      const draft = scenario.build({ name: args.name, task: args.task, tool: args.tool, approval: args.approved,
        arguments: args.arguments.map(a => ({ path: a.path, type: a.type, expected: a.value, planned: a.value })),
        responses: args.response.map(r => ({ path: r.path, type: r.type, value: r.value })),
        guard: args.mustNot ?? null, outputContains: args.outputContains });
      return { ...draft, validation: checkContract(draft.contract) };
    }],
    plumbcheck_save_project: ['Save a contract as a new project, or as the next revision of an existing one (pass projectId and expectedRevision, the revision you read, so a newer edit is never overwritten). Validates first: an invalid contract is not saved and every problem is returned. Earlier revisions are kept.', {
      contract: json, name: z.string().min(1).max(200).optional(), task: z.string().min(1).max(12000).optional(), projectId: id.optional(), expectedRevision: z.number().int().positive().optional(),
    }, WRITE, loose({ saved: z.boolean(), projectId: z.string().optional(), revision: z.number().optional(), errors: z.array(problem).optional() }), relay('plumbcheck_save_project', false)],
    plumbcheck_delete_project: ['Permanently delete a saved project and its kept revisions (run history stays). Requires confirm: true and the exact project name.', { projectId: id, name: z.string().min(1).max(200), confirm: z.literal(true) }, { ...WRITE, destructiveHint: true },
      loose({ deleted: z.boolean(), projectId: z.string() }), relay('plumbcheck_delete_project', false)],
    plumbcheck_list_examples: ['List the bundled example contracts (name, title, mode, case count). Read one with the resource plumbcheck://examples/{name} or plumbcheck_get_reference.', {}, RO,
      z.object({ examples: z.array(loose({ name: z.string(), title: z.string(), mode: z.string(), cases: z.number() })) }),
      async () => ({ examples: (await exampleFiles()).map(e => ({ name: e.name, title: e.contract.name, description: e.contract.description ?? '', mode: contractMode(e.contract), cases: e.contract.cases.length, uri: `plumbcheck://examples/${e.name}` })) })],
    plumbcheck_get_reference: ['Read PlumbCheck reference material as text: the contract JSON Schema, the contract-writing guide, the MCP guide, or a bundled example (pass its name from plumbcheck_list_examples). Same content as the plumbcheck:// resources, for clients that only support tools.', { topic: z.enum(['contract-schema', 'contracts-guide', 'mcp-guide', 'example']), example: z.string().min(1).max(200).optional() }, RO,
      z.object({ topic: z.string(), mimeType: z.string(), text: z.string() }), async ({ topic, example }) => ({ topic, ...await reference(topic, example) })],
    plumbcheck_create_from_example: ['Save a bundled example contract as a new project.', { example: z.string().min(1).max(200), name: z.string().min(1).max(200).optional() }, WRITE,
      loose({ saved: z.boolean(), projectId: z.string().optional(), revision: z.number().optional() }), async ({ example, name }) => {
        const found = (await exampleFiles()).find(e => e.name === example) ?? (() => { throw new BridgeError(`No example named "${example}". Call plumbcheck_list_examples.`, 'not-found'); })();
        return save(name ?? found.contract.name, found.contract);
      }],
    plumbcheck_run_suite: ['Run offline checks for a saved project revision (fixture replay of its planned calls). This cannot spend model credits or execute code. Returns a run id at once: read the outcome with plumbcheck_wait_for_run. Reuse the same idempotencyKey when retrying.', { projectId: id, revision: z.number().int().positive(), idempotencyKey: z.string().min(1).max(128) }, WRITE,
      run, relay('plumbcheck_run_suite', false)],
    plumbcheck_wait_for_run: ['Wait (up to timeoutSeconds) until a run finishes, then return its status and summary. Use instead of polling plumbcheck_get_run; call again if it is still running.', { runId: id, timeoutSeconds: z.number().int().min(1).max(45).default(30) }, RO,
      loose({ id: z.string(), status: z.string(), finished: z.boolean() }), async ({ runId, timeoutSeconds }) => {
        const deadline = Date.now() + timeoutSeconds * 1000;
        for (;;) {
          const { report, ...current } = await call('plumbcheck_get_run', { runId }, { readOnly: true });
          const finished = TERMINAL.includes(current.status);
          if (finished || Date.now() >= deadline) return { ...current, finished, ...(report ? { passed: report.passed } : {}), ...(finished ? {} : { note: 'Still running; call plumbcheck_wait_for_run again.' }) };
          await new Promise(resolve => setTimeout(resolve, options.pollMs ?? 250));
        }
      }],
    plumbcheck_get_run: ['Read a run\'s status and masked evidence (the full report). Only "passed" means the checks passed.', { runId: id }, RO, run, relay('plumbcheck_get_run', true)],
    plumbcheck_list_runs: ['List runs, newest first, filtered by project, status and start date, with pagination.', {
      projectId: id.optional(), status: z.enum(['queued', 'running', 'passed', 'failed', 'error', 'cancelled', 'interrupted', 'imported']).optional(), since: z.string().max(40).optional().describe('ISO date'), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(100).default(20),
    }, RO, loose({ runs: z.array(run), total: z.number() }), relay('plumbcheck_list_runs', true)],
    plumbcheck_explain_run: ['Explain a finished run in plain language: each failed case, each failure code, what it means, how to fix it, and the masked expected-vs-actual differences.', { runId: id }, RO,
      loose({ runId: z.string(), status: z.string(), explanation: z.string(), failedCases: z.array(loose({ name: z.string(), failures: z.array(failureOut) })).optional() }), relay('plumbcheck_explain_run', true)],
    plumbcheck_compare_runs: ['Compare two completed runs from the same saved project, case by case (also across revisions).', { left: id, right: id }, RO,
      loose({ left: z.string(), right: z.string(), changes: z.array(loose({ name: z.string() })) }), relay('plumbcheck_compare_runs', true)],
    plumbcheck_cancel_run: ['Cancel a queued or active run. Finished jobs are immutable.', { runId: id }, { ...WRITE, idempotentHint: true }, run, relay('plumbcheck_cancel_run', false)],
    plumbcheck_export_report: ['Write a finished run\'s report as HTML, JSON and/or JUnit XML into a folder (absolute path; created if needed). Never overwrites an existing file. Returns the file paths.', { runId: id, directory: z.string().min(1).max(1000), formats: z.array(z.enum(['html', 'json', 'junit'])).min(1).max(3).optional() }, WRITE,
      z.object({ runId: z.string(), files: z.array(z.object({ format: z.string(), path: z.string() })) }), relay('plumbcheck_export_report', false)],
    plumbcheck_replay: ['Replay a list of tool calls against one saved case\'s fixtures and policies, and report every difference (wrong tool, wrong arguments, forbidden or unapproved calls, missing steps). Nothing real runs.', { projectId: id, caseName: z.string().min(1).max(200), calls: z.array(toolCall).min(1).max(200) }, RO,
      loose({ passed: z.boolean(), failures: z.array(failureOut) }), relay('plumbcheck_replay', true)],
    plumbcheck_record_mcp_session: ['Start a real MCP server (command + args), make the given tool calls against it, record every request and response, and save them as a new project whose replay is a regression test. This RUNS the command and calls the REAL tools: use a test account and synthetic data. Requires consent: true.', {
      command: z.string().min(1).max(1000), args: z.array(z.string().max(4000)).max(100).default([]), cwd: z.string().max(1000).optional(), env: z.record(z.string(), z.string().max(4000)).optional(),
      calls: z.array(toolCall).min(1).max(100), projectName: z.string().min(1).max(200).optional(), caseName: z.string().min(1).max(200).default('Recorded session'), consent: z.literal(true),
    }, { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      loose({ saved: z.boolean(), projectId: z.string().optional(), revision: z.number().optional(), recordedCalls: z.number().optional() }), async (args, extra) => {
        // Fail before any real tool runs if the recording could not be saved afterwards.
        const before = await status();
        if (!before.running) throw new BridgeError(`${before.message} Nothing was recorded.`, 'not-running');
        const transport = new StdioClientTransport({ command: args.command, args: args.args, cwd: args.cwd, env: { ...getDefaultEnvironment(), ...(args.env ?? {}) }, stderr: 'ignore' });
        const client = new Client({ name: 'plumbcheck-recorder', version });
        await client.connect(transport, { timeout: 15000 });
        try {
          const listed = (await client.listTools(undefined, { timeout: 15000 })).tools;
          // client.request, not callTool: callTool would replace a response that breaks the server's own outputSchema with a client-side error, and the fixture must hold what the server really sent.
          const recorder = createRecorder({ callTool: request => client.request({ method: 'tools/call', params: request }, CallToolResultSchema, { timeout: 30000, signal: extra?.signal }) });
          for (const c of args.calls) {
            if (extra?.signal?.aborted) throw new BridgeError('Recording was cancelled; nothing was saved.', 'cancelled');
            await recorder.callTool({ name: c.tool, arguments: c.arguments }).catch(() => { /* the error is recorded as the fixture result */ });
          }
          if (extra?.signal?.aborted) throw new BridgeError('Recording was cancelled; nothing was saved.', 'cancelled');
          const fixtures = (await recorder.snapshot()).map(f => ({ ...f, arguments: escapeArguments(f.arguments) }));
          const recorded = recordingToContract({ name: args.caseName, suiteName: args.projectName ?? `Recorded ${basename(args.command)} session`.slice(0, 200), fixtures, includeOutput: false, tools: declaredTools(listed, unique(fixtures.map(f => f.tool))) });
          // Planned mode: the recorded calls become the expected calls, so plumbcheck_run_suite replays them and plumbcheck_replay diffs new ones.
          recorded.cases = recorded.cases.map(({ input, ...c }) => ({ ...c, calls: args.calls.map(({ tool, arguments: a }) => ({ tool, arguments: a })) }));
          return { ...await save(recorded.name, recorded), recordedCalls: fixtures.length };
        } finally { await client.close().catch(() => {}); }
      }],
    plumbcheck_sync_list: ['List snapshots on the paired sync relay (pair the device in the app first).', {}, { ...RO, openWorldHint: true },
      z.object({ snapshots: z.array(loose({ id: z.string() })) }), args => call('plumbcheck_sync_list', args, { readOnly: true, timeoutMs: SYNC_TIMEOUT })],
    plumbcheck_sync_upload: ['Upload a saved project (and optionally its latest report) to the paired sync relay. Fixture data leaves this computer; API keys never do. Requires consent: true.', { projectId: id, consent: z.literal(true), includeReport: z.boolean().default(false) }, { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      loose({ id: z.string() }), args => call('plumbcheck_sync_upload', args, { readOnly: false, timeoutMs: SYNC_TIMEOUT })],
  };

  for (const [name, [description, shape, annotations, outputSchema, handler]] of Object.entries(tools)) {
    server.registerTool(name, { description, inputSchema: z.object(shape).strict(), outputSchema, annotations }, async (args, extra) => {
      try { const result = await handler(args, extra); return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }; }
      catch (error) { return { isError: true, content: [{ type: 'text', text: error.message || 'The requested operation failed.' }] }; }
    });
  }

  const text = (uri, { mimeType, text: body }) => ({ contents: [{ uri: uri.href, mimeType, text: body }] });
  server.registerResource('contract-schema', 'plumbcheck://schema/contract', { title: 'PlumbCheck contract JSON Schema', mimeType: 'application/schema+json' },
    async uri => text(uri, await reference('contract-schema')));
  server.registerResource('contracts-guide', 'plumbcheck://docs/contracts', { title: 'Writing PlumbCheck contracts', mimeType: 'text/markdown' },
    async uri => text(uri, await reference('contracts-guide')));
  server.registerResource('mcp-guide', 'plumbcheck://docs/mcp', { title: 'PlumbCheck and MCP', mimeType: 'text/markdown' },
    async uri => text(uri, await reference('mcp-guide')));
  server.registerResource('example', new ResourceTemplate('plumbcheck://examples/{name}', {
    list: async () => ({ resources: (await exampleFiles()).map(e => ({ uri: `plumbcheck://examples/${e.name}`, name: e.name, title: e.contract.name, mimeType: 'application/json' })) }),
  }), { title: 'Example contract', mimeType: 'application/json' }, async (uri, { name }) => text(uri, await reference('example', name)));

  const prompt = (name, title, description, argsSchema, body) => server.registerPrompt(name, { title, description, argsSchema }, args => ({ messages: [{ role: 'user', content: { type: 'text', text: body(args) } }] }));
  prompt('write_contract_for_my_agent', 'Write a contract for my agent', 'Turn a description of your agent, its tools and its rules into a saved, passing PlumbCheck test.', { agent: z.string().describe('What the agent does, which tools it has, and what it must never do') }, ({ agent }) =>
    `Create a PlumbCheck test for this agent:\n\n${agent}\n\nSteps:\n1. Read the resource plumbcheck://schema/contract and plumbcheck://docs/contracts (and an example from plumbcheck_list_examples).\n2. Write a planned-mode contract: policies (allow, deny, requireApproval), one case per behaviour with the calls the agent should make, fixtures with realistic simulated responses, and expect.never for actions that must not happen. For a single call, plumbcheck_draft_contract_from_description builds a valid draft.\n3. Call plumbcheck_validate_contract and fix every reported error in one pass.\n4. Save with plumbcheck_save_project, run with plumbcheck_run_suite, then plumbcheck_wait_for_run.\n5. If it fails, use plumbcheck_explain_run and decide whether the contract or the agent is wrong. Report the project id and the result.`);
  prompt('debug_failing_run', 'Debug a failing run', 'Explain why a PlumbCheck run failed and propose the fix.', { runId: z.string().describe('The failing run id') }, ({ runId }) =>
    `Debug PlumbCheck run ${runId}.\n1. Call plumbcheck_explain_run for the failed cases, codes and expected-vs-actual differences.\n2. Read the contract with plumbcheck_get_project at the run's revision.\n3. For each failure say whether the agent or the contract is wrong, in plain language.\n4. If the contract is wrong, propose the corrected contract, validate it, and save it as the next revision only after I agree. Then run it again and compare the two runs with plumbcheck_compare_runs.`);
  prompt('record_and_replay_mcp_server', 'Record and replay an MCP server', 'Record real calls to an MCP server once and turn them into an offline regression test.', { command: z.string().describe('Command that starts the MCP server, e.g. "npx my-mcp-server"') }, ({ command }) =>
    `Record a regression test for the MCP server started by: ${command}\n1. Ask me which tool calls to record and confirm the server uses a test account; recording calls the REAL tools.\n2. Call plumbcheck_record_mcp_session with the command, the calls and consent: true.\n3. Run the saved project with plumbcheck_run_suite and plumbcheck_wait_for_run.\n4. Suggest policies to add (deny, requireApproval) and expect.never rules, then show me how plumbcheck_replay reports a changed call.`);
  return server;
}
