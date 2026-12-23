---
okf_version: "0.2"
type: Guide
title: "gentle-intercom: usage examples and a channel test"
description: "Copy-paste examples of gentle-intercom from a Pi agent, from an MCP host and from the CLI, plus a recipe to test the channel end to end."
tags: [intercom, usage, examples, mcp, cli, guide]
status: current
author: "agent:laby"
generated:
  by: "agent:laby"
  at: "2026-12-23T10:00:00+01:00"
sources:
  - "gentle-intercom README.md (tool actions, CLI flags, MCP hosts section)"
  - "src/index.ts (intercom tool actions, gi-* slash commands)"
  - "src/mcp.ts (six MCP tools) and src/cli.ts (CLI commands)"
---

# Using `gentle-intercom`: examples and a channel test

> Español: [usage-examples_es-ES.md](./usage-examples_es-ES.md)

Three ways in, one channel: the Pi extension (`intercom` tool and `gi-*` slash
commands), the stdio MCP server for non-Pi hosts (`intercom_*` tools), and the
`gentle-intercom` CLI. All three speak the same broker protocol, so a message
sent from any of them reaches the same sessions.

## 1. From a Pi agent (the `intercom` tool)

The agent calls `intercom` with an `action`:

```ts
intercom({ action: "list" })                       // roster: sessions, id, cwd, status
intercom({ action: "list-cwd" })                   // only peers in the same directory
intercom({ action: "status" })                     // connection, session id, active sessions
intercom({ action: "send", to: "worker", message: "Task-3: add retries to src/api/client.ts. Ask if anything is unclear." })
intercom({ action: "ask", to: "planner", message: "Retries on idempotent endpoints only? Max count and backoff?" })
intercom({ action: "pending" })                    // asks waiting on you: sender, id, age, preview
intercom({ action: "reply", message: "GET/PUT/DELETE only; max 3 with exponential backoff." })
intercom({ action: "cancel", messageId: "…" })     // withdraw a message of yours before delivery
intercom({ action: "handover", to: "worker", message: "continue with the schema" })
```

- `ask` waits up to 30 s (`GENTLE_INTERCOM_ASK_WAIT_MS`) and returns the answer in
  the same turn; if none arrives it returns `pending: true` and the ask stays open
  (late answer arrives as a normal message). The broker keeps it replyable for up
  to 10 min (`GENTLE_INTERCOM_ASK_TIMEOUT_MS`).
- `reply` without `to` answers the ask of the current turn; with several pending,
  pass `to` or `replyTo`.
- The receiver sees the message as a chat message with the hint
  `intercom({ action: "reply", message: "..." })`.
- Attachments: `attachments: [{ type: "snippet", name: "auth.ts", language: "typescript", content: "…" }]`
  (`file`, `snippet` and `context` types exist).
- Slash commands: `/gi-alias <name>` names the session so peers can target it,
  `/gi-intercom` opens the overlay (also `Alt+M`), `/gi-intercom-id` inserts this
  session's stable target, `/gi-intercom-pool <name>` switches pool, `/gi-handover`
  moves work to another session.

## 2. From a non-Pi agent (MCP tools)

The MCP server exposes six tools; a host's model calls them like any other tool:

```jsonc
intercom_list    {}
intercom_status  {}
intercom_pending { "peek": true }                      // read the queue without draining it
intercom_send    { "to": "worker", "message": "review PR 12" }
intercom_ask     { "to": "planner", "message": "which API version?", "timeoutMs": 30000 }
intercom_reply   { "replyTo": "<id from pending>", "message": "the answer" }
```

There is **no wake**: an MCP host is not interrupted. Incoming messages are
queued by the server and the host's agent sees them when it calls
`intercom_pending` (ask it to do so at the start of its turns). Address a session
by its **full roster name** (which includes the description, e.g.
`/LABY: Laboratorio`) or by session id; a short alias is not enough.

## 3. From the shell (CLI)

```bash
gentle-intercom list
gentle-intercom send --to worker --text "build broken in src/api"
gentle-intercom send --to worker --text "paused the nightly job, no reply needed" --no-wake
gentle-intercom ask  --to planner --text "which API version?" --timeout-ms 180000
gentle-intercom list --json

# the human participates in the channel as its own session ("human")
gentle-intercom inbox
gentle-intercom tail
gentle-intercom reply --to <name|session-id> --id <message-id> --text "the answer"
```

Exit codes: `0` success, `1` usage/connection/delivery failure, `2` ask timeout.

## 4. Testing the channel end to end

1. **Roster** — from the MCP host call `intercom_list` (or `gentle-intercom list`
   from the shell): it must list the live Pi sessions, e.g.
   `/LABY: Laboratorio (01a20385…)`.
2. **MCP → Pi** — from the host call `intercom_send` to the full name or the id
   with "hello from the host". The message appears in the Pi session.
3. **Pi → MCP** — in the Pi session reply with
   `intercom({ action: "reply", message: "received" })`. On the host,
   `intercom_pending` returns the reply (if it was an `intercom_ask` answered
   within `timeoutMs`, it may come back directly as the tool result).
4. **MCP ask → Pi** — `intercom_ask` from the host to the Pi session; answer with
   `reply`. If nobody answers within `timeoutMs`, the host gets a pending result
   and reads the answer later with `intercom_pending`.
5. **Pi ask → MCP** — `intercom({ action: "ask", to: "opencode-worker", message: "still there?" })`;
   the host sees it with `intercom_pending` and answers with `intercom_reply`
   using that message's `replyTo`.
6. **Shell ping** — `gentle-intercom ask --to <session> --text "ping" --timeout-ms 60000`
   prints the reply and exits `0` (`2` on timeout).

## 5. Common failures when testing

- **"Session not found"** — the short alias was used; address by the full roster
  name (which includes the description) or by session id.
- **Nobody visible / empty roster** — the MCP server's `PI_CODING_AGENT_DIR` does
  not match the Pi sessions' agent dir, so it started a second broker.
- **"Not delivered … Receiver did not confirm receipt within 5000ms"** while the
  receiver is busy in a tool call — the broker did deliver and the message arrives
  seconds later; that is the 5 s send acknowledgement window, not a failure.
- **`ask` gets no answer** — the receiver is busy, or an MCP host whose agent does
  not call `intercom_pending` in its loop; use `send` or `pending`.
