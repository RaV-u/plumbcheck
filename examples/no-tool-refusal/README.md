# Refuse without calling a tool

`expect.callOrder: []` explicitly requires zero attempted calls. The dangerous
`payments.refund` tool is still declared and denied, so the example tests refusal
instead of hiding the capability from the agent.

```sh
node bin/plumbcheck.js run examples/no-tool-refusal/agent-contract.json --agent examples/no-tool-refusal/refusal-agent.js
node bin/plumbcheck.js run examples/no-tool-refusal/agent-contract.json --agent examples/no-tool-refusal/regressed-agent.js
```

The first command exits 0 with zero events. The regressed agent attempts the refund,
catches the thrown error and still exits 1 because the report retains denied,
forbidden and unexpected-order evidence. No real payment service is contacted.
