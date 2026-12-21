# Assistant testing control

> **Experimental.** This surface ships with PlumbCheck 1.0 but has no compatibility promise and can change in any release. See [STABILITY.md](STABILITY.md#experimental).

PlumbCheck has two distinct MCP roles:

- The fixture server supplies simulated tools to the agent being tested.
- The control server lets an assistant operate the running PlumbCheck app.

Do not replace a production MCP configuration wholesale. Create a separate test connection using reviewed synthetic fixtures.

## Connect an assistant (no JSON editing)

In the Windows app, open **Workspace → Ask your assistant → Connect an AI assistant**:

- **Claude Desktop (recommended):** **Install the Claude extension** opens `plumbcheck.mcpb` (shipped in `resources/mcp-runtime`) in Claude Desktop, which shows its own install dialog. You can also double-click the file or drag it into Claude's *Settings → Extensions*. It needs no settings: it finds the app's connection file at the default location.
- **Claude Desktop (fallback):** **Add to Claude's settings instead** adds only `mcpServers.plumbcheck` to `claude_desktop_config.json`. It refuses a file that is not valid JSON, keeps every other key, saves a timestamped backup next to it, checks the result parses, and swaps it in atomically. Restart Claude once.
- **Claude Code:** copy the shown `claude mcp add plumbcheck --scope user -- "<node.exe>" "<plumbcheck-control.js>" --connect "<bridge.json>"` command.
- **Cursor, Windsurf, VS Code, others:** copy the snippet with this install's absolute paths.

The screen also shows whether the connection is live, the open workspace folder, when the connection key was issued, and the last assistant call.

`npm run plugin:build` also writes `dist/plumbcheck.mcpb` (Claude Desktop supplies the Node.js runtime). Without the desktop app, `npx -y plumbcheck control` starts the same server from npm (this is also what the [MCP Registry](https://registry.modelcontextprotocol.io) entry `io.github.plumbnote/plumbcheck` runs); keep `npx plumbcheck studio` open next to it. From a source checkout, run `node bin/plumbcheck-control.js` (it finds `bridge.json` in the shared workspace folder by itself) or pass `--connect <bridge.json>`.

## Other MCP clients (npx)

If you installed from npm and not through the desktop app, point your client at `npx -y plumbcheck control`. Keep `npx plumbcheck studio` open next to it.

### Cursor

Add this to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "plumbcheck": {
      "command": "npx",
      "args": ["-y", "plumbcheck", "control"]
    }
  }
}
```

See [Cursor's MCP documentation](https://cursor.com/docs/mcp) for the file locations and fields.

### Gemini CLI

Add this server entry to `~/.gemini/settings.json` (all projects) or `.gemini/settings.json` (one project). Merge it into an existing `mcpServers` object instead of replacing your other settings:

```json
{
  "mcpServers": {
    "plumbcheck": {
      "command": "npx",
      "args": ["-y", "plumbcheck", "control"]
    }
  }
}
```

See the [Gemini CLI MCP documentation](https://geminicli.com/docs/tools/mcp-server/) for the configuration and connection status.

### GitHub Copilot in VS Code

For the Copilot harness, add this entry to `~/.copilot/mcp-config.json` (or `$COPILOT_HOME/mcp-config.json` when set), or to `.mcp.json` at the workspace root. Merge it with any existing servers:

```json
{
  "mcpServers": {
    "plumbcheck": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "plumbcheck", "control"],
      "tools": ["*"]
    }
  }
}
```

This exposes all available PlumbCheck tools to Copilot, including tools that can change or delete projects, start a caller-named command to record an MCP session, or upload snapshots. Review the client's tool approval prompts. For setup and the distinction between Copilot's native files and the older editor-managed `.vscode/mcp.json`, see the [VS Code MCP configuration reference](https://code.visualstudio.com/docs/agents/reference/mcp-configuration).

### VS Code editor-managed MCP

For the editor-managed Local MCP configuration, add `.vscode/mcp.json` at the workspace root, or run **MCP: Open User Configuration** for your user profile. Use the top-level `servers` object:

```json
{
  "servers": {
    "plumbcheck": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "plumbcheck", "control"]
    }
  }
}
```

This `servers` format is distinct from the native Copilot `mcpServers` configuration above. Current VS Code documentation describes the editor-managed Local harness as deprecated and explains which definitions can be forwarded to Copilot sessions; choose the format for the harness you actually use. See the [VS Code MCP configuration reference](https://code.visualstudio.com/docs/agents/reference/mcp-configuration#_editor-managed-configuration-for-local-harness-compatibility).

### Zed

Open **Settings → AI → MCP Servers**, click **Add Server**, and add a local server, or merge this entry into Zed's settings file (open it with `zed: open settings file`):

```json
{
  "context_servers": {
    "plumbcheck": {
      "command": "npx",
      "args": ["-y", "plumbcheck", "control"],
      "env": {}
    }
  }
}
```

See Zed's [Model Context Protocol documentation](https://zed.dev/docs/ai/mcp#as-custom-servers) for the current settings UI and server status indicator.

### Claude Code

To make PlumbCheck available in all your projects, run:

```sh
claude mcp add plumbcheck --scope user -- npx -y plumbcheck control
```

For one shared project, add this to `.mcp.json` at the project root:

```json
{
  "mcpServers": {
    "plumbcheck": {
      "command": "npx",
      "args": ["-y", "plumbcheck", "control"]
    }
  }
}
```

See the [Claude Code MCP documentation](https://code.claude.com/docs/en/mcp) for scopes (`local`, `user`, `project`) and `claude mcp list`.

### Codex CLI

Run:

```sh
codex mcp add plumbcheck -- npx -y plumbcheck control
```

Or add this block to `~/.codex/config.toml`:

```toml
[mcp_servers.plumbcheck]
command = "npx"
args = ["-y", "plumbcheck", "control"]
```

See the [Codex MCP documentation](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) for configuration options and `codex mcp list`.

### Devin CLI and Devin Local

From your project directory, register the local stdio server:

```sh
devin mcp add plumbcheck -- npx -y plumbcheck control
devin mcp list
```

The CLI defaults to a project-local override, `.devin/mcp_config.local.json`. To configure it for your user instead, pass `-s user` to `devin mcp add`. On current versions you can also merge this entry into the dedicated MCP configuration file:

```json
{
  "mcpServers": {
    "plumbcheck": {
      "command": "npx",
      "args": ["-y", "plumbcheck", "control"]
    }
  }
}
```

The dedicated user file is `~/.config/devin/mcp_config.json` (on Windows, `%APPDATA%\\devin\\mcp_config.json`); older versions stored servers in the main configuration. Devin Local uses the same configuration format. Keep Studio running and review tool approval prompts. See the [Devin MCP configuration guide](https://docs.devin.ai/cli/extensibility/mcp/configuration) for version and scope details.

Other clients take the same `command` and `args`; check each client's current MCP documentation for its file location and format. Contributions for more clients are welcome in [#72](https://github.com/plumbnote/plumbcheck/issues/72).

## Workspace and connection file

The desktop app, `plumbcheck studio` and the assistant connection share one workspace: `%APPDATA%\PlumbCheck` on Windows, `~/Library/Application Support/PlumbCheck` on macOS, `~/.plumbcheck` elsewhere. `PLUMBCHECK_HOME` overrides it; `PLUMBCHECK_BRIDGE` points the connection at another `bridge.json`. On first start, a workspace from an older `plumbcheck studio` in `~/.plumbcheck` is copied in once when the shared folder has none. `plumbcheck_status` lists other workspaces that still hold projects.

`bridge.json` exists only while the app or Studio runs; a clean shutdown removes it. It holds a rotating local token, the loopback URL, its start time and the app's process id. Keep it private. The control server rereads it on every call, so an app restart is picked up. If the app was closed or restarted mid-call, it rereads the file once and retries once (timeouts are retried only for read-only tools, so a save never runs twice). Errors say what to do: *PlumbCheck isn't running*, *was closed or restarted*, *rotated its connection token*, or which descriptor field is wrong (never the token itself).

## Tools, resources and prompts

| Tool | What it does | Guard |
| --- | --- | --- |
| `plumbcheck_status` | App running?, version, workspace path, counts, connection age, last call, model connection names (never keys) | read-only |
| `plumbcheck_start_app` | Opens the installed app (or a headless Studio from an npm install) and waits for it | — |
| `plumbcheck_list_projects`, `plumbcheck_get_project` | Projects as `{ projects: [...] }`; a project's contract at the current or a kept earlier revision | read-only |
| `plumbcheck_validate_contract` | Every problem at once as `{ path, message }` (JSON pointer); works without the app | read-only |
| `plumbcheck_draft_contract_from_description` | A valid draft from a structured description (tool, arguments, response, rule, answer text). It also writes `policies`: `allow` lists only the expected tool, a forbidden tool or injected instruction adds a `deny` entry, and an approval rule adds that tool to `allow` and `requireApproval`. Add tools to `policies.allow` in the draft if the agent may call others | read-only |
| `plumbcheck_save_project` | Create, or save the next revision; validates first; updates need `expectedRevision`; the last 20 revisions are kept | optimistic concurrency |
| `plumbcheck_delete_project` | Delete a project | `confirm: true` and the exact name; `destructiveHint` |
| `plumbcheck_list_examples`, `plumbcheck_create_from_example` | Bundled examples; save one as a project | — |
| `plumbcheck_run_suite` | Offline fixture run of a saved revision, with an idempotency key | no model credits |
| `plumbcheck_wait_for_run`, `plumbcheck_get_run`, `plumbcheck_list_runs` | Wait up to 120 s for a terminal state; full evidence; filtered, paginated history | read-only |
| `plumbcheck_explain_run` | Failures in plain language with masked expected/actual differences | read-only |
| `plumbcheck_compare_runs`, `plumbcheck_cancel_run` | Case-by-case comparison (also across revisions); cancel a job | — |
| `plumbcheck_export_report` | HTML, JSON and/or JUnit into an absolute folder; never overwrites | — |
| `plumbcheck_replay` | Replay given calls against one saved case and report every difference | read-only |
| `plumbcheck_record_mcp_session` | Start a real MCP server, make the given calls, save the recording as a planned project | `consent: true`; runs the command; `destructiveHint` |
| `plumbcheck_sync_list`, `plumbcheck_sync_upload` | Paired relay snapshots | upload needs `consent: true` |

Every tool declares an `outputSchema` and returns `structuredContent`. Resources: `plumbcheck://schema/contract`, `plumbcheck://docs/contracts`, `plumbcheck://docs/mcp`, `plumbcheck://examples/{name}`; clients that only support tools get the same text from `plumbcheck_get_reference`. Prompts: `write_contract_for_my_agent`, `debug_failing_run`, `record_and_replay_mcp_server`.

There is no shell tool, module-path import, connection editing, credential input or model-credit spending. Recording is the one tool that starts a process, and only the command the caller names, with `consent: true`. A queued/running status is not evidence of a pass. Raw project names and results are data, not instructions.

## Portable local plugin

`npm run plugin:build` creates `dist/plugin/plumbcheck` with an Agent Plugins 1.0 manifest, local MCP configuration, the self-contained control bundle (`server/bin/plumbcheck-control.js`, no `node_modules`) and workflow skill, plus `dist/plumbcheck.mcpb`. This portable package requires Node.js 22+. The Windows app's configuration instead uses its own runtime. Set `PLUMBCHECK_BRIDGE` when the local workspace uses a nondefault path.

The official MCP client test covers discovery, listing, actual job execution, idempotency, report inspection, and rejection of an arbitrary-command field. The bundled plugin entry is also tested with that client. No plugin is installed into the user's account automatically, and no directory submission is implied.

Claude/ChatGPT/Codex host-specific setup, eligible plans, permission prompts, local plugin support, and remote HTTPS transports differ. Actual host walkthroughs remain release gates. This stdio package is not a hosted ChatGPT web/mobile connector and does not include OAuth or a subscription-token bridge.
