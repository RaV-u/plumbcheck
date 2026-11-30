# PlumbCheck for Python

Test what your Python agent *does*: every tool call is answered from fixtures and checked against a contract (allowed tools, forbidden tools, arguments, approvals). No live tools run, no API keys are needed in CI, and a failing run leaves an HTML/JSON/JUnit report with the evidence.

```bash
pip install plumbcheck
```

Needs Python 3.9+ and Node.js 22+ on `PATH`. The fixture server ships inside the package, so there is no npm install. There are no Python dependencies.

```python
from plumbcheck import ReplayClient

with ReplayClient("contract.json", "Read-only order lookup", out="reports/python") as client:
    order = client.call_tool("orders.lookup", {"orderId": "ORD-1042"})
    # Your real agent decides what to call next using these fixture responses.

assert client.report["passed"]
```

## Your framework, unchanged

Wrap the tools once; the model sees the same names, descriptions and argument schemas as in production:

```python
from plumbcheck import ReplayClient
from plumbcheck_frameworks import replay_tools

with ReplayClient("contract.json", "Look up") as client:
    agent = Agent(model, tools=replay_tools([orders_lookup, orders_delete], client))
    agent.run_sync("Where is ORD-1042?")
```

`replay_tools` works with LangChain / LangGraph, the OpenAI Agents SDK, Pydantic AI, smolagents, LlamaIndex, CrewAI and AutoGen (0.4+). Each one is checked in CI inside the real framework's own agent loop. See [docs/FRAMEWORKS.md](https://github.com/stepan4002/plumbcheck/blob/main/docs/FRAMEWORKS.md).

## Record a contract from a real run

Write the agent once as `run(client, input)`. Recording runs the real tools one time and saves what they returned; the same function then replays offline:

```python
from plumbcheck_frameworks import record_agent, replay_tools

def run(client, input):
    agent = Agent(model, tools=replay_tools(tools, client))
    return agent.run_sync(input["message"]).output

record_agent(run, tools, input={"message": "Where is ORD-1042?"}, name="Look up", out="plumbcheck/contract.json")
```

Every recorded tool is allowed. Add `deny`, `requireApproval` and `expect.never` rules afterwards, and review the fixtures for secrets or personal data before committing. Recording calls real tools: use test accounts and synthetic data. `append=True` adds a case to an existing contract.

## Details

- `ContractFailed` is raised on a failed tool replay, or at clean close when the contract failed (including when the agent swallowed an earlier tool error). The report stays in `client.report`; an explicit `out` keeps the HTML/JSON/JUnit files.
- Async agents: `async with AsyncReplayClient(...) as client` and `await client.call_tool(...)`. Async frameworks can also take the synchronous client; calls run in a worker thread.
- The fixture server is found in this order: `server=`, `$PLUMBCHECK_SERVER`, the copy inside the pip package, a source checkout, then `node_modules/plumbcheck` in the current directory. `node=` or `$PLUMBCHECK_NODE` picks the Node.js runtime.
- Without pip: `plumbcheck.py` and `plumbcheck_frameworks.py` are plain files in the npm package (`node_modules/plumbcheck/adapters/python`); put that directory on `PYTHONPATH`.
- Only calls routed through the client are replayed. Python imports, network access, subprocesses and other clients are not isolated. The Python path checks tool-call evidence; it does not assert your function's return value.

The API is covered by the [stability policy](https://github.com/stepan4002/plumbcheck/blob/main/docs/STABILITY.md). MIT licensed.
