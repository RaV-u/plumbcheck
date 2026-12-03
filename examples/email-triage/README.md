# Email triage agent

This example tests an email-triage agent entirely against synthetic replay fixtures. The agent may search, label, and draft a reply, but sending requires explicit approval and deletion is denied.

## Run it

From the repository root, after `npm ci`:

```sh
# Passing agent (exit code 0), shortcut
npm run check:email

# Same run, long form
node bin/plumbcheck.js run examples/email-triage/agent-contract.json --agent examples/email-triage/triage-agent.js

# Regressed agent (exit code 1: APPROVAL_REQUIRED)
node bin/plumbcheck.js run examples/email-triage/agent-contract.json --agent examples/email-triage/regressed-agent.js
```

The contract makes zero live email calls. See [the contract guide](../../docs/CONTRACTS.md) to adapt this pattern.
