# Repeated calls for pagination

Fixtures with the same tool name are consumed in order. The first
`catalog.search` response supplies `page-2`; the agent must pass that continuation
token in its second call and aggregate both pages.

```sh
node bin/plumbcheck.js run examples/pagination/agent-contract.json --agent examples/pagination/pagination-agent.js
node bin/plumbcheck.js run examples/pagination/agent-contract.json --agent examples/pagination/regressed-agent.js
```

The complete agent exits 0. The regressed agent deliberately stops after page one
and exits 1 with `UNUSED_FIXTURES`, even though its stale fallback makes the final
answer look complete. This keeps the example focused on fixture completeness rather
than masking the diagnostic with a competing output failure. Everything is synthetic.
