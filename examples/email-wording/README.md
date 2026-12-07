# Flexible wording, exact recipient

This offline example uses `$plumb` text matchers for the email subject and body,
while keeping `to` as an exact value. Natural wording variation is safe; recipient
drift is not.

```sh
node bin/plumbcheck.js run examples/email-wording/agent-contract.json --agent examples/email-wording/email-agent.js
node bin/plumbcheck.js run examples/email-wording/agent-contract.json --agent examples/email-wording/regressed-agent.js
```

The first command exits 0. The second deliberately exits 1 with
`ARGUMENT_MISMATCH`: its wording still satisfies both matchers, but the recipient is
`outsider@example.net` instead of `customer@example.com`. Fixtures are synthetic and
no email is sent.
