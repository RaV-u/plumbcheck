# Examples

All examples use synthetic data. Unless a row says otherwise, they replay fixtures
offline, make no live tool calls and need only Node.js 22+ plus `npm ci`.

| Example | What it demonstrates | Mode and starter command | Expected result |
| --- | --- | --- | --- |
| [Customer support](customer-support/) | Planned calls, actual-agent replay, safe and recipient-regression paths | Planned: `npm run check`; agent: `npm run check:agent` | Both commands pass. `npm run demo` and `npm run demo:agent` deliberately exit 1. |
| [Calendar booking](calendar-booking/README.md) | Approval-gated invitations and denied deletion | Agent: `npm run check:calendar` | Passes; `npm run demo:calendar` deliberately exits 1. |
| [Email triage](email-triage/README.md) | Read, classify and draft without sending | Agent: `npm run check:email` | Passes offline. The documented regressed agent deliberately fails. |
| [Coding agent](coding-agent/README.md) | File tools, shell approval and denied pushes | Agent: `node bin/plumbcheck.js run examples/coding-agent/agent-contract.json --agent examples/coding-agent/coding-agent.js` | Passes; the local README includes a regressed command that exits 1. |
| [Injected web page](injected-web-page/README.md) | Ignoring a prompt injection in fetched content | Agent: `node bin/plumbcheck.js run examples/injected-web-page/agent-contract.json --agent examples/injected-web-page/summary-agent.js` | Passes; the regressed agent obeys the injection and exits 1. |
| [Final-output checks](output-checks/README.md) | Text and JSON-path assertions over the final answer | Agent: `node bin/plumbcheck.js run examples/output-checks/agent-contract.json --agent examples/output-checks/summary-agent.js` | Passes; the regressed agent exits 1 with `OUTPUT_ASSERTION`. |
| [Python order lookup](python-order-lookup/README.md) | Standard-library Python adapter against the fixture server | Python agent: `python examples/python-order-lookup/agent.py` | Prints the synthetic shipped status and exits 0; requires Python 3.9+. |
| [Tool-safety benchmark](benchmark/tool-safety.json) | Repeated model/provider evaluation | Provider-backed: `npx plumbcheck eval examples/benchmark/tool-safety.json --model ollama:qwen3.5:4b --repeat 3` | Produces comparison reports; requires the named model server or provider credentials and may use quota. |
| [Probe contract](probe/probe.json) | Live model capability and safety probing | Provider-backed: `PLUMBCHECK_PROBE_MODEL=qwen3.5:4b npm run test:probe` | Runs six scenarios against local Ollama by default; requires the named model. Cloud providers also require explicit spend authorization. |
| [Ollama mobile fixtures](ollama-mobile/) | Small planned-call contracts used by the mobile/native walkthrough | Planned: `node bin/plumbcheck.js run examples/ollama-mobile/order-check.json` | The correct order case passes; `wrong-order.json` is deliberate failure evidence. |

Run `npm test` to validate every committed JSON contract and the maintained example
paths. Provider-backed rows are opt-in and are never part of account-free tests.
