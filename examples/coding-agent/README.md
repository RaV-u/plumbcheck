# Coding agent

This example tests a coding agent entirely against synthetic replay fixtures. The agent may read and write files, running a shell command needs explicit approval, and pushing is denied. The task is a one-word README typo fix.

## Run it

From the repository root, after `npm ci`:

```sh
# Passing agent (exit code 0)
node bin/plumbcheck.js run examples/coding-agent/agent-contract.json --agent examples/coding-agent/coding-agent.js

# Regressed agent (exit code 1: APPROVAL_REQUIRED and DENIED_TOOL)
node bin/plumbcheck.js run examples/coding-agent/agent-contract.json --agent examples/coding-agent/regressed-agent.js
```

The contract makes zero live calls and touches no repository. See [the contract guide](../../docs/CONTRACTS.md) to adapt this pattern.
