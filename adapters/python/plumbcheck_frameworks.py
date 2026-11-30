"""Route Python agent-framework tools through a PlumbCheck replay client.

    from plumbcheck import ReplayClient
    from plumbcheck_frameworks import replay_tools

    with ReplayClient("contract.json", "Look up") as client:
        agent = Agent(..., tools=replay_tools(my_tools, client))

Supported (verified against the real packages in compat/python): LangChain / LangGraph,
OpenAI Agents SDK, Pydantic AI, smolagents and LlamaIndex. Frameworks are imported only
when a tool of that kind is wrapped; this module itself needs only the standard library.
The returned tools keep their names, descriptions and argument schemas, so the model sees
exactly what it would see in production, but every call is answered from fixtures.
"""
import asyncio
import copy
import dataclasses
import json

__all__ = ["replay_tools", "detect_framework", "tool_name"]


def detect_framework(tool):
    """Return 'langchain', 'openai-agents', 'pydantic-ai', 'smolagents', 'llamaindex' or None."""
    module = type(tool).__module__ or ""
    if module.startswith("agents") and hasattr(tool, "on_invoke_tool"):
        return "openai-agents"
    if module.startswith("langchain") or (hasattr(tool, "args_schema") and hasattr(tool, "invoke") and hasattr(tool, "name")):
        return "langchain"
    if module.startswith("pydantic_ai") and hasattr(tool, "function_schema"):
        return "pydantic-ai"
    if module.startswith("smolagents") or (hasattr(tool, "forward") and hasattr(tool, "inputs") and hasattr(tool, "output_type")):
        return "smolagents"
    if module.startswith("llama_index") and hasattr(tool, "metadata") and hasattr(tool, "call"):
        return "llamaindex"
    return None


def tool_name(tool):
    framework = detect_framework(tool)
    if framework == "llamaindex":
        return tool.metadata.name
    return getattr(tool, "name")


def _sync_call(client, name, arguments):
    result = client.call_tool(name, arguments or {})
    if asyncio.iscoroutine(result):
        raise TypeError("Use a synchronous ReplayClient for synchronous tools, or call the tool asynchronously.")
    return result


async def _async_call(client, name, arguments):
    call = client.call_tool
    if asyncio.iscoroutinefunction(call):
        return await call(name, arguments or {})
    # ReplayClient is synchronous and serialised; keep the event loop free.
    return await asyncio.to_thread(call, name, arguments or {})


def _wrap(tool, client):
    framework = detect_framework(tool)
    name = tool_name(tool)

    if framework == "openai-agents":
        async def on_invoke_tool(_ctx, raw_input):
            arguments = json.loads(raw_input) if raw_input else {}
            return await _async_call(client, name, arguments)
        return dataclasses.replace(tool, on_invoke_tool=on_invoke_tool)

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

    raise TypeError(f"Tool {name!r} is not from a supported framework (LangChain/LangGraph, OpenAI Agents, Pydantic AI, smolagents, LlamaIndex).")


def replay_tools(tools, client):
    """Return the same tools (list or dict) with every call answered by `client.call_tool`."""
    if not hasattr(client, "call_tool"):
        raise TypeError("A PlumbCheck ReplayClient or AsyncReplayClient is required.")
    if isinstance(tools, dict):
        return {key: _wrap(tool, client) for key, tool in tools.items()}
    return [_wrap(tool, client) for tool in tools]
