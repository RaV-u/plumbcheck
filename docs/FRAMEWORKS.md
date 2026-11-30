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
| [CrewAI](https://docs.crewai.com) | Python | `replay_tools(tools, client)` | `Crew.kickoff` with a scripted `BaseLLM` |
| [AutoGen](https://microsoft.github.io/autogen/) (0.4+) | Python | `replay_tools(tools, client)` | `AssistantAgent.run` with `ReplayChatCompletionClient` |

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

```bash
pip install plumbcheck        # needs Node.js 22+ on PATH; no other dependencies
```

Without pip, `adapters/python/plumbcheck.py` and `plumbcheck_frameworks.py` also ship in the npm package: put `node_modules/plumbcheck/adapters/python` on `PYTHONPATH`.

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
- **CrewAI**: `@tool` functions and `BaseTool` subclasses: `Agent(..., tools=replay_tools(tools, client))`. The tool keeps its name, description and `args_schema`.
- **AutoGen** (`autogen-agentchat` 0.4+): `FunctionTool` and other `autogen_core` tools: `AssistantAgent(..., tools=replay_tools(tools, client))`. The argument model, and so the JSON schema the model sees, is unchanged.

Async frameworks run the synchronous `ReplayClient` in a worker thread; an `AsyncReplayClient` is awaited directly. Only calls through wrapped tools are replayed: your Python code itself is not isolated.

### Record with your real Python tools

Write the agent as `run(client, input)` and wrap its tools with `replay_tools(tools, client)`. `record_agent` runs it once with a client that calls the real tools and writes the contract; the same function replays later with a `ReplayClient`:

```python
from plumbcheck import ReplayClient
from plumbcheck_frameworks import record_agent, replay_tools

def run(client, input):
    agent = Agent(model, tools=replay_tools(tools, client))
    return agent.run_sync(input["message"]).output

record_agent(run, tools, input={"message": "Where is ORD-1042?"}, name="Look up", out="plumbcheck/contract.json")

with ReplayClient("plumbcheck/contract.json", "Look up") as client:   # offline from here on
    run(client, {"message": "Where is ORD-1042?"})
```

The contract allows every recorded tool and declares each tool's description and argument schema; add `deny`, `requireApproval` and `expect.never` rules yourself. `append=True` adds a case. For lower-level control, `tools_as_client(tools)` is the real-tool client and `Recorder(client)` records any client. Recording calls real tools: use test accounts and synthetic data, and review fixtures for secrets before committing.

CrewAI requires an older `openai` package than the OpenAI Agents SDK, so CI checks it in its own environment (`compat/python/requirements-crewai.txt`).
