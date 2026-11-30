"""Smoke test for an installed `plumbcheck` wheel (run from outside the checkout with -I).

    python -I scripts/python-smoke.py examples/customer-support/agent-contract.json
"""
import json
import sys
import tempfile
from pathlib import Path

import plumbcheck
import plumbcheck_frameworks
from plumbcheck import ContractFailed, ReplayClient
from plumbcheck.frameworks import replay_tools

contract = Path(sys.argv[1]).resolve()
server = plumbcheck.find_server()
assert "site-packages" in str(server), f"expected the bundled server, got {server}"
assert replay_tools is plumbcheck_frameworks.replay_tools

with tempfile.TemporaryDirectory() as out:
    with ReplayClient(contract, "Read-only order lookup", out=out) as client:
        order = client.call_tool("orders.lookup", {"orderId": "ORD-1042"})
    assert order["status"] == "shipped", order
    assert client.report["passed"], client.report
    assert (Path(out) / "report.html").stat().st_size > 10_000, "the HTML report needs the bundled template"

# A forbidden call must fail the contract.
try:
    with ReplayClient(contract, "Read-only order lookup") as client:
        client.call_tool("orders.lookup", {"orderId": "ORD-1042"})
        client.call_tool("email.send", {"to": "customer@example.com"})
    raise AssertionError("a forbidden call passed")
except ContractFailed:
    pass

print(json.dumps({"plumbcheck": plumbcheck.__version__, "server": str(server), "ok": True}))
