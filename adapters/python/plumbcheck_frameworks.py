"""Route Python agent-framework tools through a PlumbCheck replay client, or record them.

Replay (tests):

    from plumbcheck import ReplayClient
    from plumbcheck_frameworks import replay_tools

    with ReplayClient("contract.json", "Look up") as client:
        agent = Agent(..., tools=replay_tools(my_tools, client))

Record (once, against real tools, to write the contract):

    from plumbcheck_frameworks import record_agent

    def run(client, input):
        agent = Agent(..., tools=replay_tools(my_tools, client))
        return agent.run_sync(input["message"])

    contract = record_agent(run, my_tools, input={"message": "Where is ORD-1?"}, name="Look up")

Supported (verified against the real packages in compat/python): LangChain / LangGraph,
OpenAI Agents SDK, Pydantic AI, smolagents, LlamaIndex, CrewAI and AutoGen (0.4+).
Frameworks are imported only when a tool of that kind is wrapped; this module itself needs
only the standard library. Wrapped tools keep their names, descriptions and argument
schemas, so the model sees exactly what it would see in production.
"""
import asyncio
import copy
import dataclasses
import datetime
import json
import threading
from pathlib import Path

__all__ = [
    "replay_tools", "detect_framework", "tool_name",
    "tools_as_client", "Recorder", "record_agent", "save_contract",
]

_MISSING = object()
_MAX_DESCRIPTION = 2000


def _from(tool, *prefixes):
    """True if the tool's class, or any base class, comes from one of these packages."""
    for cls in type(tool).__mro__:
        module = getattr(cls, "__module__", "") or ""
        if any(module == p or module.startswith(p + ".") for p in prefixes):
            return True
    return False


def detect_framework(tool):
    """Return 'openai-agents', 'autogen', 'crewai', 'langchain', 'pydantic-ai', 'smolagents', 'llamaindex' or None."""
    if _from(tool, "agents") and hasattr(tool, "on_invoke_tool"):
        return "openai-agents"
    if _from(tool, "autogen_core") and hasattr(tool, "run_json") and hasattr(tool, "args_type"):
        return "autogen"
    if _from(tool, "crewai") and hasattr(tool, "run") and hasattr(tool, "args_schema"):
        return "crewai"
    if _from(tool, "langchain_core", "langchain") or (hasattr(tool, "args_schema") and hasattr(tool, "invoke") and hasattr(tool, "name")):
        return "langchain"
    if _from(tool, "pydantic_ai") and hasattr(tool, "function_schema"):
        return "pydantic-ai"
    if _from(tool, "smolagents") or (hasattr(tool, "forward") and hasattr(tool, "inputs") and hasattr(tool, "output_type")):
        return "smolagents"
    if _from(tool, "llama_index") and hasattr(tool, "metadata") and hasattr(tool, "call"):
        return "llamaindex"
    return None


def tool_name(tool):
    if detect_framework(tool) == "llamaindex":
        return tool.metadata.name
    return getattr(tool, "name")


def _result_value(result):
    """MCP-shaped results that carry only text become the parsed text, as in the JS adapters."""
    if isinstance(result, dict) and isinstance(result.get("content"), list) and "structuredContent" not in result:
        text = "\n".join(c.get("text", "") for c in result["content"] if isinstance(c, dict) and c.get("type") == "text")
        try:
            return json.loads(text)
        except ValueError:
            return text
    return result


def _sync_call(client, name, arguments):
    result = client.call_tool(name, arguments or {})
    if asyncio.iscoroutine(result):
        result.close()
        raise TypeError("Use a synchronous ReplayClient for synchronous tools, or call the tool asynchronously.")
    return _result_value(result)


async def _async_call(client, name, arguments):
    call = client.call_tool
    if asyncio.iscoroutinefunction(call):
        return _result_value(await call(name, arguments or {}))
    # ReplayClient is synchronous and serialised; keep the event loop free.
    return _result_value(await asyncio.to_thread(call, name, arguments or {}))


def _crewai_description(tool):
    # CrewAI rewrites `description` into "Tool Name: ... Tool Description: <original>".
    text = tool.description or ""
    marker = "Tool Description:"
    return text.split(marker, 1)[1].strip() if marker in text else text


def _wrap(tool, client):
    framework = detect_framework(tool)
    name = tool_name(tool)

    if framework == "openai-agents":
        async def on_invoke_tool(_ctx, raw_input):
            arguments = json.loads(raw_input) if raw_input else {}
            return await _async_call(client, name, arguments)
        return dataclasses.replace(tool, on_invoke_tool=on_invoke_tool)

    if framework == "autogen":
        from autogen_core.tools import BaseTool

        class ReplayedTool(BaseTool):
            async def run(self, args, cancellation_token):
                return await _async_call(client, name, args.model_dump(mode="json", exclude_unset=True))

        return ReplayedTool(tool.args_type(), tool.return_type(), name, tool.description)

    if framework == "crewai":
        from crewai.tools.base_tool import Tool

        return Tool(name=name, description=_crewai_description(tool), args_schema=tool.args_schema,
                    func=lambda **kwargs: _sync_call(client, name, kwargs),
                    result_as_answer=getattr(tool, "result_as_answer", False))

    if framework == "langchain":
        from langchain_core.tools import StructuredTool

        def func(**kwargs):
            return _sync_call(client, name, kwargs)

        async def coroutine(**kwargs):
            return await _async_call(client, name, kwargs)
        return StructuredTool.from_function(func=func, coroutine=coroutine, name=name, description=tool.description, args_schema=tool.args_schema, return_direct=getattr(tool, "return_direct", False))

    if framework == "pydantic-ai":
        from pydantic_ai import Tool

        async def function(**kwargs):
            return await _async_call(client, name, kwargs)
        return Tool.from_schema(function, name=name, description=tool.description or "", json_schema=tool.function_schema.json_schema, takes_ctx=False)

    if framework == "smolagents":
        wrapped = copy.copy(tool)
        wrapped.forward = lambda *args, **kwargs: _sync_call(client, name, kwargs if kwargs else dict(zip(tool.inputs.keys(), args)))
        return wrapped

    if framework == "llamaindex":
        from llama_index.core.tools import FunctionTool

        def fn(**kwargs):
            return _sync_call(client, name, kwargs)

        async def async_fn(**kwargs):
            return await _async_call(client, name, kwargs)
        return FunctionTool(fn=fn, metadata=tool.metadata, async_fn=async_fn)

    raise TypeError(f"Tool {name!r} is not from a supported framework (LangChain/LangGraph, OpenAI Agents, Pydantic AI, smolagents, LlamaIndex, CrewAI, AutoGen).")


def replay_tools(tools, client):
    """Return the same tools (list or dict) with every call answered by `client.call_tool`."""
    if not hasattr(client, "call_tool"):
        raise TypeError("A PlumbCheck ReplayClient, AsyncReplayClient or Recorder is required.")
    if isinstance(tools, dict):
        return {key: _wrap(tool, client) for key, tool in tools.items()}
    return [_wrap(tool, client) for tool in tools]


# ---------------------------------------------------------------------------------------
# Recording: run the REAL tools once and write what they returned into a contract.
# ---------------------------------------------------------------------------------------

def _resolve(value):
    """Return a coroutine's result from synchronous code, even inside a running event loop."""
    if not asyncio.iscoroutine(value):
        return value
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(value)
    box = {}

    def runner():
        try:
            box["value"] = asyncio.run(value)
        except BaseException as error:  # Re-raised in the calling thread.
            box["error"] = error
    thread = threading.Thread(target=runner)
    thread.start()
    thread.join()
    if "error" in box:
        raise box["error"]
    return box["value"]


def _default(value):
    if hasattr(value, "model_dump"):
        return value.model_dump(mode="json")
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        return dataclasses.asdict(value)
    if isinstance(value, (set, tuple)):
        return list(value)
    return str(value)


def _jsonable(value):
    return json.loads(json.dumps(value, default=_default))


def _escape(value):
    """Recorded arguments are data: an object carrying `$plumb` is wrapped so it never acts as a matcher."""
    if isinstance(value, list):
        return [_escape(item) for item in value]
    if isinstance(value, dict):
        if "$plumb" in value:
            return {"$plumb": "literal", "value": value}
        return {key: _escape(item) for key, item in value.items()}
    return value


def _schema(tool, framework):
    try:
        if framework == "openai-agents":
            return tool.params_json_schema
        if framework == "autogen":
            return tool.schema.get("parameters")
        if framework in ("crewai", "langchain"):
            schema = tool.args_schema
            return schema if isinstance(schema, dict) else schema.model_json_schema()
        if framework == "pydantic-ai":
            return tool.function_schema.json_schema
        if framework == "llamaindex":
            return tool.metadata.get_parameters_dict()
        if framework == "smolagents":
            return {"type": "object", "properties": {k: {key: v[key] for key in ("type", "description") if key in v} for k, v in tool.inputs.items()}}
    except Exception:
        return None
    return None


def _declaration(tool):
    """`{description, inputSchema}` for the contract's `tools` field, keeping only what validates."""
    framework = detect_framework(tool)
    entry = {}
    description = tool.metadata.description if framework == "llamaindex" else _crewai_description(tool) if framework == "crewai" else getattr(tool, "description", None)
    if isinstance(description, str) and description.strip():
        entry["description"] = description.strip()[:_MAX_DESCRIPTION]
    schema = _schema(tool, framework)
    if isinstance(schema, dict) and schema.get("type") == "object":
        try:
            schema = _jsonable(schema)
            if len(json.dumps(schema)) <= 20000:
                entry["inputSchema"] = schema
        except (TypeError, ValueError):
            pass
    return entry


def _invoke_real(tool, framework, name, arguments):
    if framework == "openai-agents":
        from agents.tool_context import ToolContext
        raw = json.dumps(arguments)
        return tool.on_invoke_tool(ToolContext(context=None, tool_name=name, tool_call_id="plumbcheck-record", tool_arguments=raw), raw)
    if framework == "autogen":
        from autogen_core import CancellationToken
        return tool.run_json(arguments, CancellationToken())
    if framework == "crewai":
        return tool.run(**arguments)
    if framework == "langchain":
        return tool.invoke(arguments)
    if framework == "pydantic-ai":
        if tool.takes_ctx:
            raise TypeError(f"Tool {name!r} needs a Pydantic AI RunContext; record it through an MCP server or a plain function instead.")
        return tool.function(**arguments)
    if framework == "smolagents":
        return tool.forward(**arguments)
    if framework == "llamaindex":
        return tool.call(**arguments).raw_output
    raise TypeError(f"Tool {name!r} is not from a supported framework.")


class _RealTools:
    """A client whose `call_tool` runs the real framework tools."""

    def __init__(self, tools):
        items = tools.items() if isinstance(tools, dict) else ((tool_name(t), t) for t in tools)
        self._table = {}
        for key, tool in items:
            framework = detect_framework(tool)
            if framework is None:
                raise TypeError(f"Tool {key!r} is not from a supported framework.")
            self._table[tool_name(tool)] = (tool, framework)
        self.tools = {name: _declaration(tool) for name, (tool, _) in self._table.items()}

    def call_tool(self, name, arguments=None):
        if name not in self._table:
            raise KeyError(f"Unknown tool {name!r}.")
        tool, framework = self._table[name]
        return _resolve(_invoke_real(tool, framework, name, dict(arguments or {})))


def tools_as_client(tools):
    """A `call_tool` client that runs the REAL framework tools (list or dict), for recording."""
    return _RealTools(tools)


class Recorder:
    """Wraps a client, passing every call through and keeping it as a fixture.

    Hand it to `replay_tools(tools, recorder)` exactly where a test passes a ReplayClient.
    """

    def __init__(self, client):
        if not hasattr(client, "call_tool"):
            raise TypeError("Recorder needs a client with call_tool; use tools_as_client(tools).")
        self.client = client
        self.fixtures = []
        self._lock = threading.Lock()

    def call_tool(self, name, arguments=None):
        arguments = dict(arguments or {})
        entry = {"tool": name, "arguments": _escape(_jsonable(arguments))}
        with self._lock:
            self.fixtures.append(entry)  # Call order, even when calls overlap.
        try:
            result = _resolve(self.client.call_tool(name, arguments))
        except Exception as error:
            entry["result"] = {"isError": True, "content": [{"type": "text", "text": str(error) or type(error).__name__}]}
            raise
        entry["result"] = _jsonable(result)
        return result

    def contract(self, *, name="Recorded run", suite_name="Recorded agent", description=None,
                 input=_MISSING, output=_MISSING, include_output=True, existing=None):
        """An agent-mode contract (dict) with one case built from the recorded calls."""
        fixtures = [f for f in self.fixtures if "result" in f]
        include = include_output and output is not _MISSING and output is not None
        if not fixtures and not include:
            raise ValueError("Nothing was recorded: the agent made no tool calls and returned no output.")
        case = {"name": name, "description": description or f"Recorded on {datetime.date.today().isoformat()} from a real run. Real tools were called once to capture these responses."}
        if input is not _MISSING and input is not None:
            case["input"] = _jsonable(input)
        case["fixtures"] = copy.deepcopy(fixtures)
        if include:
            case["expect"] = {"output": _jsonable(output)}
        used = list(dict.fromkeys(f["tool"] for f in fixtures))
        if existing:
            suite = copy.deepcopy(existing)
            if any(c.get("name") == name for c in suite.get("cases", [])):
                raise ValueError(f"The contract already has a case named {name!r}. Choose another name.")
            if any("calls" in c for c in suite.get("cases", [])):
                raise ValueError('Recordings can only be appended to agent-mode contracts (cases without "calls").')
            suite["cases"].append(case)
            # No policies means "fixture tools are allowed"; keep the existing cases' tools allowed.
            if "policies" in suite:
                policies = dict(suite["policies"] or {})
            else:
                policies = {"allow": list(dict.fromkeys(f["tool"] for c in suite["cases"][:-1] for f in c.get("fixtures", [])))}
            denied = policies.get("deny", [])
            policies["allow"] = list(dict.fromkeys(policies.get("allow", []) + [t for t in used if t not in denied]))
            suite["policies"] = policies
        else:
            suite = {"version": 1, "name": suite_name, "description": "Recorded with plumbcheck_frameworks.record_agent. Review the fixtures for secrets or personal data before committing.", "policies": {"allow": used}, "cases": [case]}
        declared = {t: d for t, d in (getattr(self.client, "tools", None) or {}).items() if t in used and d}
        if declared:
            suite["tools"] = {**suite.get("tools", {}), **declared}
        return suite


def record_agent(agent, tools, *, input=None, name="Recorded run", out=None, append=False, **options):
    """Run `agent(client, input)` once against the REAL tools and return a contract (dict).

    `agent` wraps its tools with `replay_tools(tools, client)`, so the same function replays
    later with a ReplayClient. `tools` is a list/dict of framework tools or any client with
    `call_tool`. With `out`, the contract is also written there (`append=True` adds a case).
    Real tools run: use test accounts and synthetic data.
    """
    recorder = Recorder(tools if hasattr(tools, "call_tool") else tools_as_client(tools))
    output = _resolve(agent(recorder, copy.deepcopy(input)))
    existing = None
    if out and append and Path(out).exists():
        existing = json.loads(Path(out).read_text(encoding="utf-8-sig"))
    suite = recorder.contract(name=name, input=input, output=output, existing=existing, **options)
    if out:
        save_contract(suite, out)
    return suite


def save_contract(suite, path):
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(suite, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return target
