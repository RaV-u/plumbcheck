# Check selected fields in a final answer

This offline example runs a local agent module that summarizes a synthetic library pickup. The [contract](agent-contract.json) checks three dotted paths in the returned JSON.

| Path | Check |
| --- | --- |
| `summary.status` | `equals` requires the value `"ready"`. |
| `summary.message` | `contains` requires the text `Moon Atlas`. |
| `summary.note` | `notContains` requires a note that omits `cancelled`. |

The passing answer also includes `summary.locale`. Fields outside the selected paths can vary without breaking these assertions. A missing path fails every operator, including `notContains`. The regressed agent drops the note, so its report shows `OUTPUT_ASSERTION` at `summary.note`.

From the repository root after `npm ci`, run both agent replays:

```sh
# Exit 0: all final-output checks pass.
node bin/plumbcheck.js run examples/output-checks/agent-contract.json --agent examples/output-checks/summary-agent.js

# Exit 1: the required note is missing.
node bin/plumbcheck.js run examples/output-checks/agent-contract.json --agent examples/output-checks/regressed-agent.js
```

These commands make zero live tool calls. Use `--agent` to evaluate the returned answer. Planned-call mode skips final-output checks. See the [contract guide](../../docs/CONTRACTS.md#final-output-checks) for the full syntax.
