---
okf_version: "0.2"
type: Guide
title: Installing gentle-intercom-mcp in a host
description: "How to connect Claude Code, Codex, OpenCode (and MCP-capable hosts such as Grok Build / AGY) to gentle-intercom through the MCP server, without installing any other intercom extension."
tags: [mcp, install, guide, intercom, lab]
status: current
author: "agent:laby"
generated:
  by: "agent:laby"
  at: "2026-12-23T11:00:00+01:00"
sources:
  - "gentle-intercom main @ a323c0a (merged from lab/agent-intercom-mcp)"
  - "Claude Code MCP docs (claude mcp add -- npx <pkg>)"
  - "openai/codex codex-rs/cli/src/mcp_cmd.rs (codex mcp add ... -- <COMMAND>)"
  - "opencode.ai/docs/mcp-servers (shows mcp.servers.<name>; the 1.19.6 CLI writes mcp.<name>)"
  - "Verified live 2026-12-22: @modelcontextprotocol/sdk client, Claude Code 2.1.356, Codex CLI 0.179.0, OpenCode CLI 1.19.6"
  - "npm registry 2026-12-23: gentle-intercom latest 0.20.9; bins gentle-intercom and gentle-intercom-mcp"
  - "docs.grok.com/build/features/mcp-servers (grok mcp add ... -- cmd; ~/.grok/config.toml)"
  - "antigravity.google/docs/mcp/ (agy mcp add --type stdio NAME -- cmd; ~/.gemini/config/mcp_config.json)"
---

# Installing `gentle-intercom-mcp` in a host

> Español: [mcp-install_es-ES.md](./mcp-install_es-ES.md)

## 1. What it is

A stdio MCP server that lets a non-Pi host use the `gentle-intercom` channel.
It speaks **our own** broker protocol (`pi-intercom` v1) over the local broker
socket, with the same `IntercomClient` the Pi extension and the CLI use — no
other intercom package is installed or required.

Tools exposed: `intercom_list`, `intercom_status`, `intercom_send`,
`intercom_ask`, `intercom_reply`, `intercom_pending`.

## 2. Generic host configuration (any MCP host)

The package is published on npm (read the current version with
`npm view gentle-intercom version`). Installing it globally puts both bins on
PATH, `gentle-intercom` and `gentle-intercom-mcp`. Pin the version you verified;
a moving tag says nothing:

```bash
npm view gentle-intercom version          # e.g. 0.20.9
npm install -g gentle-intercom@<version>
```

Or run it from a clone; the server runs through its `tsx` dependency:

```bash
git clone https://github.com/IAI-00-IAI/gentle-intercom.git ~/gentle-intercom
cd ~/gentle-intercom && npm install
```

Every MCP host that runs stdio servers takes the same three fields — command, args, env:

```json
{
  "mcpServers": {
    "gentle-intercom": {
      "command": "node",
      "args": ["/home/ricardo/gentle-intercom/src/mcp.mjs", "--name", "my-host-worker"],
      "env": {
        "PI_CODING_AGENT_DIR": "/home/ricardo/.gentle-shell/agent"
      }
    }
  }
}
```

With the npm install the same entry is `"command": "gentle-intercom-mcp"` and
`"args": ["--name", "my-host-worker"]`. The sections below give each host's own
declaration form (Claude Code, Codex, OpenCode, Grok Build, AGY).

The server entry point is the package's `src/mcp.mjs` (also the
`gentle-intercom-mcp` bin once the package is installed):

```bash
node <package>/src/mcp.mjs --name <session-name>
```

Options and environment:

| What | Default | Notes |
|---|---|---|
| `--name <n>` or `GENTLE_INTERCOM_MCP_NAME` | `mcp-<pid>` | Name shown in `intercom_list` |
| `GENTLE_INTERCOM_MCP_MODEL` | `mcp-client` | Model string shown in the roster |
| `PI_CODING_AGENT_DIR` | `~/.gentle-shell/agent` | **Must match the Pi sessions' agent dir**; see §7 |

Smoke check (one line in, one line out):

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}' \
  | node src/mcp.mjs --name doc-smoke
```

Expected: `{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{}},"serverInfo":{"name":"gentle-intercom-mcp","version":"0.1.0"}}}`.
If this fails, nothing below will work.

Examples of using the tools from a host, and a recipe to test the channel end to end: [usage-examples.md](usage-examples.md).

## 3. Claude Code

CLI (verified live with Claude Code 2.1.356, 2026-12-22 — put the **name first** and one `-e` per variable; options pass everything after them into `--env`, so the name must come before them):

```bash
claude mcp add gentle-intercom \
  -e PI_CODING_AGENT_DIR="$HOME/.gentle-shell/agent" \
  -- node /path/to/gentle-intercom/src/mcp.mjs --name claude-worker
```

`--transport stdio` is accepted but unnecessary (stdio is the default). Under npm 12 install scripts are skipped: run `node node_modules/@anthropic-ai/claude-code/install.cjs` once if `claude` reports the native binary is missing.

Or a project `.mcp.json`:

```json
{
  "mcpServers": {
    "gentle-intercom": {
      "command": "node",
      "args": ["/path/to/gentle-intercom/src/mcp.mjs", "--name", "claude-worker"],
      "env": { "PI_CODING_AGENT_DIR": "/home/ricardo/.gentle-shell/agent" }
    }
  }
}
```

Check: `claude mcp list` health-checks the server and prints `✔ Connected` — that works before signing in. In the session, `/mcp`.

## 4. Codex

CLI (`codex mcp add <NAME> -- <COMMAND>...`, with `--env KEY=VALUE`; verified live with codex-cli 0.179.0, 2026-12-22):

```bash
codex mcp add gentle-intercom \
  --env PI_CODING_AGENT_DIR="$HOME/.gentle-shell/agent" \
  -- node /path/to/gentle-intercom/src/mcp.mjs --name codex-worker
```

The entry lands in `~/.codex/config.toml`:

```toml
[mcp_servers.gentle-intercom]
command = "node"
args = ["/path/to/gentle-intercom/src/mcp.mjs", "--name", "codex-worker"]
env = { PI_CODING_AGENT_DIR = "/home/ricardo/.gentle-shell/agent" }
```

Check: `codex mcp list` (shows the entry as `enabled`; unlike Claude Code and OpenCode it does not health-check the process).

## 5. OpenCode

CLI (`opencode mcp add <name> [--env KEY=VALUE] -- <command>...`; verified live with opencode CLI 1.19.6, 2026-12-22):

```bash
opencode mcp add gentle-intercom \
  --env PI_CODING_AGENT_DIR="$HOME/.gentle-shell/agent" \
  -- node /path/to/gentle-intercom/src/mcp.mjs --name opencode-worker
```

That command writes this to `~/.config/opencode/opencode.jsonc` — note `mcp.<name>`, **not** `mcp.servers.<name>` (some documentation still shows the old nesting; the 1.19.6 CLI and the 2.6.7 desktop app read the flat form):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "gentle-intercom": {
      "type": "local",
      "command": ["node", "/path/to/gentle-intercom/src/mcp.mjs", "--name", "opencode-worker"],
      "environment": { "PI_CODING_AGENT_DIR": "/home/ricardo/.gentle-shell/agent" }
    }
  }
}
```

Check: `opencode mcp list` shows `✓ gentle-intercom connected`.

`disabled: true` keeps it configured without connecting (there is no `enabled` field).

## 6. Grok Build and AGY (Antigravity)

Both hosts declare local MCP servers themselves (their docs, checked 2026-12-22).

**Grok Build** (`grok mcp add <name> -- <command...>`):

```bash
grok mcp add gentle-intercom -- node /path/to/gentle-intercom/src/mcp.mjs --name grok-worker
```

`grok mcp add` has no documented `--env`; the environment goes in the config it
writes (`~/.grok/config.toml`, or `.grok/config.toml` in the project with
`--scope project`):

```toml
[mcp_servers.gentle-intercom]
command = "node"
args = ["/path/to/gentle-intercom/src/mcp.mjs", "--name", "grok-worker"]
env = { PI_CODING_AGENT_DIR = "/home/ricardo/.gentle-shell/agent" }
```

Check: `grok mcp list`; `grok mcp doctor gentle-intercom` diagnoses it.

**AGY** (`agy mcp add --type stdio <name> -- <command...>`, env with `-e/--env`):

```bash
agy mcp add --type stdio -e PI_CODING_AGENT_DIR="$HOME/.gentle-shell/agent" \
  gentle-intercom -- node /path/to/gentle-intercom/src/mcp.mjs --name agy-worker
```

Its config is `~/.gemini/config/mcp_config.json`:

```json
{
  "mcpServers": {
    "gentle-intercom": {
      "command": "node",
      "args": ["/path/to/gentle-intercom/src/mcp.mjs", "--name", "agy-worker"],
      "env": { "PI_CODING_AGENT_DIR": "/home/ricardo/.gentle-shell/agent" }
    }
  }
}
```

Check: `agy mcp list`.

## 7. The one thing that usually goes wrong: the broker directory

`getAgentDirPath()` uses `PI_CODING_AGENT_DIR` when set, otherwise
`~/.gentle-shell/agent`; the broker lives under `<agentDir>/gentle-intercom`.
If a shell or an MCP host does not inherit that variable, the server starts a
**second broker** in its own directory: it connects fine and lists nobody, and
the Pi sessions do not see it either. Set `PI_CODING_AGENT_DIR` in the host's
MCP config to the same value the Pi session has (in gentle-shell it is
`~/.gentle-shell/agent`).

## 8. How it behaves (and what it does not do)

- **No wake.** An MCP client is not interrupted: incoming messages are queued
  by the server and the model reads them with `intercom_pending` (which drains
  the queue; pass `peek: true` to keep it). Ask the host's agent to call
  `intercom_pending` at the start of its turns if you want it to notice
  messages.
- `intercom_ask` waits for a reply up to `timeoutMs` (default 30 s); if none
  arrives the ask stays open and the answer shows up in `intercom_pending`.
- `intercom_reply` needs the `replyTo` id of a message already seen via
  `intercom_pending`.
- No attachments in this version.
- The server spawns the broker if it is not running, same as the extension.

## 9. Verified live (2026-12-22)

With the installed CLIs and no paid subscription on the host (registration and
health checks do not need a model account):

| Host / client | Version | Command | Result |
|---|---|---|---|
| Official MCP SDK client (`@modelcontextprotocol/sdk`) | latest, 2026-12-22 | `initialize`, `listTools`, `callTool intercom_list` | `serverInfo` `gentle-intercom-mcp 0.1.0`; 6 tools; `intercom_list` returned the real roster |
| Claude Code | 2.1.356 | `claude mcp add gentle-intercom -e … -- node …/mcp.mjs` then `claude mcp list` | `✔ Connected` |
| Codex CLI | 0.179.0 | `codex mcp add gentle-intercom --env … -- node …/mcp.mjs` then `codex mcp list` | entry `enabled` (no health check) |
| OpenCode CLI | 1.19.6 | `opencode mcp add gentle-intercom --env … -- node …/mcp.mjs` then `opencode mcp list` | `✓ gentle-intercom connected` |

The five installers in `/mnt/ricardoHP/Descargas/agentes` (`claude-desktop`,
`chatgpt`, `grok-bot`, `opencode-desktop`, `Antigravity.tar.gz`) are desktop
GUI applications that need a vendor account to chat; for a CLI-level check the
CLIs come from npm (`opencode-ai`, `@openai/codex`, `@anthropic-ai/claude-code`).
The actual model turn (tools being called by the host's model) is still
unverified until a provider is configured.

### Model turn (OpenCode + local llama-swap, 2026-12-22)

Provider: `llamaswap` (`@ai-sdk/openai-compatible`) at
`http://192.168.2.11:8092/v1`, model `bonsai2.5-PQ2-148k-V`, configured in
`opencode.jsonc` under `provider.llamaswap` with `options.baseURL` and
`models["bonsai2.5-PQ2-148k-V"]`.

- `opencode run --model llamaswap/bonsai2.5-PQ2-148k-V "Call the intercom_list
  tool…"` → the model called `gentle-intercom_intercom_list` (MCP tools are
  namespaced `<server>_<tool>` in OpenCode), got the real roster and listed the
  sessions. Tool call + output are in the `--format json` events.
- `intercom_send` from the same session delivered a message to a live Pi
  session (broker delivered, the Pi session received it). Two things to know:
  - Address a session by its **full** `name` (names include the description,
    e.g. `/LABY: Laboratorio`) or by session id; the short alias is not enough.
  - The MCP result reported `Not delivered … Receiver did not confirm receipt
    within 5000ms` while the receiver was busy in a tool call; the broker had
    delivered and the message arrived seconds later. That is the core send
    acknowledgement window, not an MCP issue — treat "not delivered" with that
    reason as "delivered, receipt late".
