/**
 * Framework adapters: route an agent framework's tool calls through a PlumbCheck
 * client (replay, or a recorder), and turn real framework tools into a client for
 * `plumbcheck record`. No framework is imported here; tools are recognised by shape.
 *
 * Supported: Vercel AI SDK, OpenAI Agents SDK, LangChain.js / LangGraph.js, Mastra
 * and LlamaIndex.TS. Everything else that exposes `callTool` already works directly.
 */

/** Which framework a tool object comes from, or null. */
export function detectFramework(tool) {
  if (!tool || (typeof tool !== 'object' && typeof tool !== 'function')) return null;
  if (tool.type === 'function' && typeof tool.invoke === 'function' && typeof tool.name === 'string') return 'openai-agents';
  if (typeof tool._call === 'function' && typeof tool.invoke === 'function' && typeof tool.name === 'string') return 'langchain';
  if (typeof tool.call === 'function' && typeof tool.metadata?.name === 'string') return 'llamaindex';
  if (typeof tool.id === 'string' && typeof tool.execute === 'function' && 'inputSchema' in tool) return 'mastra';
  if (typeof tool.execute === 'function' && ('inputSchema' in tool || 'parameters' in tool)) return 'ai-sdk';
  return null;
}

/** The name a tool is offered under. Record-shaped collections use their keys. */
export function toolName(tool, key) {
  const framework = detectFramework(tool);
  if (key !== undefined && (framework === 'ai-sdk' || framework === 'mastra')) return key;
  if (framework === 'llamaindex') return tool.metadata.name;
  if (framework === 'mastra') return tool.id;
  if (typeof tool?.name === 'string') return tool.name;
  if (key !== undefined) return key;
  throw new TypeError('Cannot determine this tool\'s name. Pass tools as an object keyed by name.');
}

/**
 * Convert a replayed tool result into the value a framework tool returns. MCP-shaped
 * results (`content` / `structuredContent` / `isError`) are unwrapped; recorded plain
 * values pass through unchanged. An `isError` result throws, like a failing tool.
 */
export function toolResultValue(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  const mcpShaped = Array.isArray(result.content) || Object.hasOwn(result, 'structuredContent') || result.isError === true;
  if (!mcpShaped) return result;
  const text = Array.isArray(result.content) ? result.content.filter(c => c?.type === 'text').map(c => c.text).join('\n') : '';
  if (result.isError) throw new Error(text || 'Tool returned an error.');
  if (Object.hasOwn(result, 'structuredContent')) return result.structuredContent;
  try { return JSON.parse(text); } catch { return text; }
}

const parseInput = input => {
  if (typeof input !== 'string') return input ?? {};
  try { return JSON.parse(input || '{}'); } catch { return {}; }
};

/** A copy of an instance with some methods replaced, keeping its class (instanceof checks). */
function override(instance, methods) {
  const copy = Object.create(Object.getPrototypeOf(instance));
  Object.defineProperties(copy, Object.getOwnPropertyDescriptors(instance));
  return Object.assign(copy, methods);
}

function wrapOne(tool, name, client, { raw = false } = {}) {
  const replay = async args => {
    const result = await client.callTool({ name, arguments: args ?? {} });
    return raw ? result : toolResultValue(result);
  };
  switch (detectFramework(tool)) {
    case 'ai-sdk': return { ...tool, execute: input => replay(input) };
    case 'openai-agents': return { ...tool, invoke: (_runContext, input) => replay(parseInput(input)) };
    // `_call` is what StructuredTool.invoke reaches for both class and `tool()` tools.
    case 'langchain': return override(tool, { _call: input => replay(typeof input === 'string' ? { input } : input), func: input => replay(input) });
    case 'mastra': return override(tool, { execute: input => replay(input) });
    // FunctionTool keeps state in private fields, so build a new one through its own
    // constructor with the same metadata (name, description, JSON Schema parameters).
    case 'llamaindex': return typeof tool.constructor === 'function' && tool.constructor !== Object ? new tool.constructor(input => replay(input), tool.metadata) : { ...tool, metadata: tool.metadata, call: input => replay(input) };
    default: throw new TypeError(`Tool "${name}" is not from a supported framework (AI SDK, OpenAI Agents, LangChain/LangGraph, Mastra, LlamaIndex).`);
  }
}

/**
 * Return the same tools, in the same shape (array or keyed object), with every call
 * routed to `client.callTool`. Use inside a `--agent` module with the replay client.
 */
export function replayTools(tools, client, options = {}) {
  if (typeof client?.callTool !== 'function') throw new TypeError('A PlumbCheck client with callTool(request) is required.');
  if (Array.isArray(tools)) return tools.map(tool => wrapOne(tool, toolName(tool), client, options));
  if (tools && typeof tools === 'object') return Object.fromEntries(Object.entries(tools).map(([key, tool]) => [key, wrapOne(tool, toolName(tool, key), client, options)]));
  throw new TypeError('Pass an array of tools or an object of tools keyed by name.');
}

function invokeReal(tool, args) {
  switch (detectFramework(tool)) {
    case 'ai-sdk': return tool.execute(args, { toolCallId: 'plumbcheck-record', messages: [] });
    case 'openai-agents': return tool.invoke(undefined, JSON.stringify(args));
    case 'langchain': return tool.invoke(args);
    case 'mastra': return tool.execute(args, {});
    case 'llamaindex': return tool.call(args);
    default: throw new TypeError('Unsupported tool.');
  }
}

/** A `{ callTool }` client that runs the REAL framework tools, for `plumbcheck record --tools`. */
export function toolsAsClient(tools) {
  const entries = Array.isArray(tools) ? tools.map(tool => [toolName(tool), tool]) : Object.entries(tools ?? {}).map(([key, tool]) => [toolName(tool, key), tool]);
  for (const [name, tool] of entries) if (!detectFramework(tool)) throw new TypeError(`Tool "${name}" is not from a supported framework.`);
  const table = new Map(entries);
  return {
    async callTool({ name, arguments: args }) {
      if (!table.has(name)) throw new Error(`Unknown tool "${name}".`);
      return invokeReal(table.get(name), args ?? {});
    },
  };
}
