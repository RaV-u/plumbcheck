import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createRecorder } from './replay.js';
import { validateSuite } from './validation.js';

const MAX_DESCRIPTION = 2000;

/** Accepts a `{ callTool }` client or an object of `name -> async (args) => result` functions. */
export function toolClient(tools) {
  if (typeof tools?.callTool === 'function') return tools;
  if (!tools || typeof tools !== 'object') throw new TypeError('Tools must be a client with callTool(request) or an object of tool functions.');
  const fns = Object.entries(tools).filter(([, fn]) => typeof fn === 'function');
  if (!fns.length) throw new TypeError('The tools module exports no tool functions.');
  const table = Object.fromEntries(fns);
  return {
    async callTool({ name, arguments: args }) {
      if (!Object.hasOwn(table, name)) throw new Error(`Unknown tool "${name}".`);
      return table[name](args ?? {});
    },
  };
}

const unique = values => [...new Set(values)];

/** Recorded arguments are data: wrap any object carrying `$plumb` so it can never act as a matcher. */
export function escapeArguments(args) {
  const escape = value => {
    if (Array.isArray(value)) return value.map(escape);
    if (value === null || typeof value !== 'object') return value;
    if (Object.hasOwn(value, '$plumb')) return { $plumb: 'literal', value };
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, escape(item)]));
  };
  return Object.fromEntries(Object.entries(args ?? {}).map(([key, item]) => [key, escape(item)]));
}

/** Clean declared tools from an MCP tools/list result into the contract `tools` field. */
export function declaredTools(listed = [], used = []) {
  const out = {};
  for (const tool of listed) {
    if (!tool || typeof tool.name !== 'string' || !used.includes(tool.name)) continue;
    const entry = {};
    if (typeof tool.description === 'string' && tool.description) entry.description = tool.description.slice(0, MAX_DESCRIPTION);
    if (tool.inputSchema && typeof tool.inputSchema === 'object' && tool.inputSchema.type === 'object' && JSON.stringify(tool.inputSchema).length <= 20_000) entry.inputSchema = tool.inputSchema;
    if (Object.keys(entry).length) out[tool.name] = entry;
  }
  return out;
}

function validateAppend(existing, name = 'Recorded run') {
  if (existing === undefined) return;
  if (Array.isArray(existing?.cases) && existing.cases.some(c => c && Object.hasOwn(c, 'calls'))) throw new Error('Recordings can only be appended to agent-mode contracts (cases without "calls").');
  validateSuite(existing, { mode: 'agent' });
  if (existing.cases.some(c => c.name === name)) throw new Error(`The contract already has a case named "${name}". Choose another --name.`);
}

/**
 * Build an agent-mode contract case from recorded fixtures. Every recorded tool is
 * allowed; add deny/requireApproval rules yourself afterwards.
 */
export function recordingToContract({ name = 'Recorded run', suiteName = 'Recorded agent', description, input, fixtures, output, includeOutput = true, tools, existing } = {}) {
  if (!Array.isArray(fixtures)) throw new TypeError('fixtures must be an array.');
  if (!fixtures.length && !(includeOutput && output !== undefined)) throw new Error('Nothing was recorded: the agent made no tool calls and returned no output.');
  const testCase = { name, description: description ?? `Recorded on ${new Date().toISOString().slice(0, 10)} from a real run. Real tools were called once to capture these responses.` };
  if (input !== undefined) testCase.input = input;
  testCase.fixtures = fixtures;
  if (includeOutput && output !== undefined) testCase.expect = { output };
  const recordedTools = unique(fixtures.map(f => f.tool));
  let suite;
  if (existing !== undefined) {
    validateAppend(existing, name);
    suite = structuredClone(existing);
    suite.cases.push(testCase);
    // No policies means "fixture tools are allowed"; keep the existing cases' tools allowed when adding rules.
    const base = suite.policies ?? { allow: unique(existing.cases.flatMap(c => (c.fixtures ?? []).map(f => f.tool))) };
    suite.policies = { ...base, allow: unique([...(base.allow ?? []), ...recordedTools.filter(t => !(base.deny ?? []).includes(t))]) };
  } else {
    suite = { version: 1, name: suiteName, description: 'Recorded with plumbcheck record. Review the fixtures for secrets or personal data before committing.', policies: { allow: recordedTools }, cases: [testCase] };
  }
  if (tools && Object.keys(tools).length) suite.tools = { ...(suite.tools ?? {}), ...tools };
  validateSuite(suite, { mode: 'agent' });
  return suite;
}

/**
 * Run a trusted agent function once against REAL tools and capture every call.
 * This executes the real tools. Use test accounts and synthetic data.
 */
export async function recordAgent({ agent, tools, input, name, ...rest }) {
  if (typeof agent !== 'function') throw new TypeError('agent must be a function (client, { input, name }) => output.');
  validateAppend(rest.existing, name);
  const recorder = createRecorder(toolClient(tools));
  const client = Object.freeze({ callTool: request => recorder.callTool(request) });
  let output, failure;
  try { output = await agent(client, { input: structuredClone(input), name }); }
  catch (error) { failure = error; }
  const fixtures = await recorder.snapshot();
  if (failure) throw Object.assign(new Error(`The agent threw while recording: ${failure.message}`), { fixtures });
  return recordingToContract({ ...rest, name, input, fixtures, output });
}

/**
 * A stdio MCP proxy: start the real server `command`, pass every message through,
 * and capture tools/call requests with their responses. Resolves with the fixtures
 * and the server's tool list when the client disconnects and the server exits.
 */
export function recordMcp(command, args = [], { input = process.stdin, output = process.stdout, log = process.stderr, spawnOptions = {} } = {}) {
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'], shell: false, ...spawnOptions });
  const pending = new Map(); // request id -> fixture under construction
  const listRequests = new Set();
  const fixtures = [];
  let listed = [];
  const clientLines = createInterface({ input });
  clientLines.on('line', line => {
    try {
      const message = JSON.parse(line);
      if (message?.method === 'tools/call' && Object.hasOwn(message, 'id')) {
        const entry = { tool: String(message.params?.name ?? ''), arguments: structuredClone(message.params?.arguments ?? {}) };
        fixtures.push(entry); pending.set(message.id, entry);
      } else if (message?.method === 'tools/list' && Object.hasOwn(message, 'id')) listRequests.add(message.id);
    } catch { /* Not JSON: forward unchanged and let the server answer. */ }
    child.stdin.write(`${line}\n`);
  });
  clientLines.on('close', () => child.stdin.end());
  const serverLines = createInterface({ input: child.stdout });
  serverLines.on('line', line => {
    try {
      const message = JSON.parse(line);
      if (pending.has(message?.id)) {
        const entry = pending.get(message.id); pending.delete(message.id);
        entry.result = message.error ? { isError: true, content: [{ type: 'text', text: String(message.error.message ?? 'Tool error') }] } : message.result;
      } else if (listRequests.has(message?.id)) {
        listRequests.delete(message.id);
        if (Array.isArray(message.result?.tools)) listed = listed.concat(message.result.tools);
      }
    } catch { /* Forward unchanged. */ }
    output.write(`${line}\n`);
  });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => {
      const complete = fixtures.filter(f => Object.hasOwn(f, 'result'));
      if (complete.length !== fixtures.length) log.write(`PlumbCheck record: ${fixtures.length - complete.length} call(s) had no response and were left out.\n`);
      resolve({ fixtures: complete.map(f => ({ ...f, arguments: escapeArguments(f.arguments) })), tools: declaredTools(listed, unique(complete.map(f => f.tool))), exitCode: code });
    });
  });
}
