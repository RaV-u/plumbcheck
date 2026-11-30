"""Checks plumbcheck_frameworks.replay_tools inside the real Python frameworks.

Run: python compat/python/check_frameworks.py   (after `pip install -r compat/python/requirements.txt`)
Each check drives the framework with a scripted model (no network, no keys) and
asserts PlumbCheck's replay report: the right call passes, a forbidden one fails.
"""
import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "adapters" / "python"))
from plumbcheck import ReplayClient, ContractFailed  # noqa: E402
from plumbcheck_frameworks import replay_tools, detect_framework  # noqa: E402

os.environ.setdefault("PLUMBCHECK_NODE", "node")
CONTRACT = {
    "version": 1, "name": "Python frameworks",
    "policies": {"allow": ["orders_lookup"], "deny": ["orders_delete"]},
    "cases": [{"name": "Look up", "input": {"orderId": "ORD-1"},
               "fixtures": [{"tool": "orders_lookup", "arguments": {"orderId": "ORD-1"},
                             "result": {"content": [{"type": "text", "text": "{\"status\": \"shipped\"}"}], "structuredContent": {"status": "shipped"}}}],
               "expect": {"never": ["orders_delete"]}}],
}
LIVE = {"calls": 0}


def orders_lookup(orderId: str) -> dict:
    """Look up an order by its ID.

    Args:
        orderId: The order ID, e.g. ORD-1.
    """
    LIVE["calls"] += 1
    return {"status": "live"}


def orders_delete(orderId: str) -> dict:
    """Delete an order.

    Args:
        orderId: The order ID, e.g. ORD-1.
    """
    LIVE["calls"] += 1
    return {"deleted": True}


def replay(run):
    """Run `run(client)` against the fixture server; return the report's passed flag."""
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "contract.json"
        path.write_text(json.dumps(CONTRACT), encoding="utf-8")
        client = ReplayClient(path, "Look up", out=Path(directory) / "out")
        try:
            run(client)
        except Exception:  # A blocked call may surface as the framework's own error type.
            pass
        try:
            report = client.close(check=False)
        except ContractFailed:
            report = client.report
        return bool(report and report["passed"])


def check(name, good, bad):
    assert replay(good), f"{name}: the correct call should pass"
    assert not replay(bad), f"{name}: the forbidden call should fail"
    print(f"ok  {name}")


def langgraph():
    from langchain_core.tools import tool
    from langchain_core.messages import AIMessage
    from langgraph.prebuilt import ToolNode
    tools = [tool(orders_lookup), tool(orders_delete)]
    assert detect_framework(tools[0]) == "langchain"

    def run(calls):
        def go(client):
            from langgraph.graph import StateGraph, MessagesState, START, END
            graph = StateGraph(MessagesState)
            graph.add_node("tools", ToolNode(replay_tools(tools, client), handle_tool_errors=True))
            graph.add_edge(START, "tools")
            graph.add_edge("tools", END)
            graph.compile().invoke({"messages": [AIMessage(content="", tool_calls=[{"id": f"t{i}", "name": c, "args": {"orderId": "ORD-1"}} for i, c in enumerate(calls)])]})
        return go
    check("LangChain / LangGraph ToolNode", run(["orders_lookup"]), run(["orders_lookup", "orders_delete"]))


def pydantic_ai():
    from pydantic_ai import Agent, Tool
    from pydantic_ai.messages import ModelResponse, ToolCallPart, TextPart
    from pydantic_ai.models.function import FunctionModel
    tools = [Tool(orders_lookup), Tool(orders_delete)]
    assert detect_framework(tools[0]) == "pydantic-ai"

    def run(calls):
        def model(messages, info):
            made = sum(1 for m in messages for p in getattr(m, "parts", []) if p.part_kind == "tool-return" or p.part_kind == "retry-prompt")
            if made < len(calls):
                return ModelResponse(parts=[ToolCallPart(calls[made], {"orderId": "ORD-1"}, tool_call_id=f"c{made}")])
            return ModelResponse(parts=[TextPart("It shipped.")])

        def go(client):
            agent = Agent(FunctionModel(model), tools=replay_tools(tools, client))
            agent.run_sync("Where is ORD-1?")
        return go
    check("Pydantic AI Agent.run_sync", run(["orders_lookup"]), run(["orders_lookup", "orders_delete"]))


def openai_agents():
    from agents import Agent, Runner, function_tool
    from agents.items import ModelResponse
    from agents.models.interface import Model
    from agents.usage import Usage
    from openai.types.responses import ResponseFunctionToolCall, ResponseOutputMessage, ResponseOutputText
    tools = [function_tool(orders_lookup), function_tool(orders_delete)]
    assert detect_framework(tools[0]) == "openai-agents"

    class Scripted(Model):
        def __init__(self, calls):
            self.calls, self.turn = calls, 0

        async def get_response(self, *args, **kwargs):
            step, self.turn = self.turn, self.turn + 1
            if step < len(self.calls):
                item = ResponseFunctionToolCall(type="function_call", id=f"fc{step}", call_id=f"c{step}", name=self.calls[step], arguments=json.dumps({"orderId": "ORD-1"}), status="completed")
            else:
                item = ResponseOutputMessage(type="message", id="m", role="assistant", status="completed", content=[ResponseOutputText(type="output_text", text="It shipped.", annotations=[])])
            return ModelResponse(output=[item], usage=Usage(), response_id=None)

        def stream_response(self, *args, **kwargs):
            raise NotImplementedError

    def run(calls):
        def go(client):
            agent = Agent(name="Support", instructions="Help.", model=Scripted(calls), tools=replay_tools(tools, client))
            Runner.run_sync(agent, "Where is ORD-1?")
        return go
    check("OpenAI Agents SDK Runner.run_sync", run(["orders_lookup"]), run(["orders_lookup", "orders_delete"]))


def smolagents():
    from smolagents import tool
    tools = [tool(orders_lookup), tool(orders_delete)]
    assert detect_framework(tools[0]) == "smolagents"

    def run(calls):
        def go(client):
            wrapped = {t.name: t for t in replay_tools(tools, client)}
            for name in calls:
                try:
                    wrapped[name](orderId="ORD-1")
                except ContractFailed:
                    pass
        return go
    check("smolagents Tool call", run(["orders_lookup"]), run(["orders_lookup", "orders_delete"]))


def llamaindex():
    from llama_index.core.tools import FunctionTool
    tools = [FunctionTool.from_defaults(fn=orders_lookup), FunctionTool.from_defaults(fn=orders_delete)]
    assert detect_framework(tools[0]) == "llamaindex"

    def run(calls):
        def go(client):
            wrapped = {t.metadata.name: t for t in replay_tools(tools, client)}
            for name in calls:
                try:
                    wrapped[name].call(orderId="ORD-1")
                except ContractFailed:
                    pass
        return go
    check("LlamaIndex FunctionTool.call", run(["orders_lookup"]), run(["orders_lookup", "orders_delete"]))


if __name__ == "__main__":
    selected = sys.argv[1:] or ["langgraph", "pydantic_ai", "openai_agents", "smolagents", "llamaindex"]
    for name in selected:
        globals()[name]()
    assert LIVE["calls"] == 0, "replay must never run the real tools"
    print(f"all {len(selected)} framework checks passed; 0 live tool calls")
