# Framework adapters

Keep your agent exactly as it is. Wrap its tools once, and PlumbCheck answers every tool call from fixtures and checks it against the contract. The model still sees the same tool names, descriptions and argument schemas as in production.

| Framework | Language | Wrap with | Verified through |
| --- | --- | --- | --- |
| [Vercel AI SDK](https://ai-sdk.dev) | JS/TS | `replayTools(tools, client)` | `generateText` tool loop with a scripted model |
| [OpenAI Agents SDK](https://openai.github.io/openai-agents-js/) | JS/TS | `replayTools(tools, client)` | `run(agent)` with a scripted model |
| [LangChain.js / LangGraph.js](https://js.langchain.com) | JS/TS | `replayTools(tools, client)` | LangGraph `ToolNode` |
| [Mastra](https://mastra.ai) | JS/TS | `replayTools(tools, client)` | `Tool.execute` |
| [LlamaIndex.TS](https://ts.llamaindex.ai) | JS/TS | `replayTools(tools, client)` | `FunctionTool.call` |
| [LangChain / LangGraph](https://python.langchain.com) | Python | `replay_tools(tools, client)` | LangGraph `ToolNode` in a compiled graph |
| [OpenAI Agents SDK](https://openai.github.io/openai-agents-python/) | Python | `replay_tools(tools, client)` | `Runner.run_sync` with a scripted model |
| [Pydantic AI](https://ai.pydantic.dev) | Python | `replay_tools(tools, client)` | `Agent.run_sync` with `FunctionModel` |
| [smolagents](https://huggingface.co/docs/smolagents) | Python | `replay_tools(tools, client)` | `Tool.__call__` |
| [LlamaIndex](https://docs.llamaindex.ai) | Python | `replay_tools(tools, client)` | `FunctionTool.call` |

"Verified through" is what CI runs on every change against pinned framework versions ([`compat/frameworks`](../compat/frameworks), [`compat/python`](../compat/python)): a correct tool call passes and a forbidden one fails, with zero live tool calls. Anything that can call a tool through an MCP client, or through a `callTool({ name, arguments })` function, works without an adapter.

## JavaScript and TypeScript

Write a test module for `plumbcheck run contract.json --agent test-agent.js`. PlumbCheck passes the replay `client`; your real agent code runs with wrapped tools:

```js
// test-agent.js
import { replayTools } from 'plumbcheck';
import { tools, runSupportAgent } from '../src/agent.js';   // your production code

export default async function (client, { input }) {
  return runSupportAgent(input, { tools: replayTools(tools, client) });
}
```

`replayTools` keeps the shape you pass (an array, or an object keyed by tool name as the AI SDK and Mastra use) and the tools' classes, so framework type checks still pass.

**Vercel AI SDK**

```js
const result = await generateText({ model, tools: replayTools({ orders_lookup: lookupTool }, client), stopWhen: stepCountIs(5), prompt });
```

**OpenAI Agents SDK**

```js
const agent = new Agent({ name: 'Support', instructions, tools: replayTools([lookupTool, deleteTool], client) });
const { finalOutput } = await run(agent, input.message);
```

**LangChain.js / LangGraph.js**

```js
const agent = createReactAgent({ llm, tools: replayTools([lookupTool, deleteTool], client) });
```

**Mastra / LlamaIndex.TS**: pass `replayTools(tools, client)` wherever the agent takes its tools.

### Record with your real framework tools

`toolsAsClient(tools)` turns the same tools into a client that runs them for real, so a recording uses your production tool code:

```js
import { recordAgent, toolsAsClient } from 'plumbcheck';
const contract = await recordAgent({ agent: testAgent, tools: toolsAsClient(tools), input, name: 'Ship notice' });
```

or from the CLI: export `toolsAsClient(tools)` as the default of a module and pass it to `plumbcheck record --tools`.

### Results

Fixture results written MCP-style (`{ content, structuredContent }`) are unwrapped to `structuredContent`, or to the parsed text, before your tool returns them; an `isError` result throws like a failing tool. Recorded plain values are returned unchanged. Pass `{ raw: true }` to get the stored result as is.

## Python

Copy `adapters/python/plumbcheck.py` and `adapters/python/plumbcheck_frameworks.py` into your test path (or put `node_modules/plumbcheck/adapters/python` on `PYTHONPATH`).

```python
from plumbcheck import ReplayClient
from plumbcheck_frameworks import replay_tools

with ReplayClient("contract.json", "Look up", out="reports/python") as client:
    agent = Agent(model, tools=replay_tools([orders_lookup, orders_delete], client))   # Pydantic AI
    agent.run_sync("Where is ORD-1042?")
assert client.report["passed"]
```

The same `replay_tools(tools, client)` call works for:

- **LangChain / LangGraph**: `create_react_agent(llm, replay_tools(tools, client))`; returns `StructuredTool`s with the original argument schema.
- **OpenAI Agents SDK**: `Agent(..., tools=replay_tools([function_tool(f), ...], client))`.
- **Pydantic AI**: tools built with `Tool(fn)`; schemas are carried over with `Tool.from_schema`.
- **smolagents**: `@tool` functions and `Tool` subclasses.
- **LlamaIndex**: `FunctionTool` objects; sync and async calls are both replayed.

Async frameworks run the synchronous `ReplayClient` in a worker thread; an `AsyncReplayClient` is awaited directly. Only calls through wrapped tools are replayed: your Python code itself is not isolated.

CrewAI and AutoGen are not covered yet. Contributions with a check in `compat/python` are welcome.
