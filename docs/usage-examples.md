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

## 2b. Rooms (multi-agent, persistent)

```ts
intercom({ action: "room", op: "list" })
intercom({ action: "room", op: "join", room: "design" })             // creates it with you as admin
intercom({ action: "room", op: "grant", room: "design", participant: "worker", level: "comment" })
intercom({ action: "room", op: "post", room: "design", message: "I think A because…" })
intercom({ action: "room", op: "propose", room: "design", topic: "codec", message: "use A" })
intercom({ action: "room", op: "decide", room: "design", topic: "codec", message: "adopt A", replyTo: "<proposal id>", basis: ["<arg id>"] })
intercom({ action: "room", op: "read", room: "design", since: 0 })
```

Attribution on entries: `gentle-intercom room post design --text "…" --via-device movil-ricardo --via-label Ricardo`
(entry `via: {device, label}`; omitted on the console).

MCP (`intercom_room`): `{ "op": "join", "room": "design" }`, `{ "op": "post", "room": "design", "message": "…" }`,
`{ "op": "read", "room": "design", "since": 0 }`. CLI: `gentle-intercom room join design`,
`gentle-intercom room post design --text "…"`, `gentle-intercom room read design --since 0`.

Federated room: pass `host: "<gatewaySessionId>@fed:<fingerprint>"` (e.g. `human@fed:6f6285b6`) on
`join`/`post`/`propose`/`decide`/`read`. Offline host: a new room fails (`room_host_offline`); a post
to an existing room is queued (`queued: true`) and the operator is notified — `room outbox` lists it,
`room flush` retries.

For daemons/hosts using the CLI: see [rooms-cli-contract.md](rooms-cli-contract.md).

Fan-out: proposals and decisions reach every room participant; messages in a proposal thread reach the proposal's participants (replyTo/basis/topic); connected `rooms-v1` clients get `room_entry`, offline participants get an inbox message notice (`room-notice:<room>:<entryId>`, read with `inbox`/`intercom_pending`/`room read`).

`room acl` and `room grant` outputs resolve each participant against the live roster (`resolved: {status, name?, sessionId?}` in JSON; `(connected as "bob")` etc. in text) and `grant` adds a non-blocking `warning` for a participant no connected session matches.

### Rooms as interlocutors and the overlay

```ts
intercom({ action: "room", op: "link", room: "target", sourceRoom: "source", level: "decide", kinds: ["decision"], topics: ["codec"] })
intercom({ action: "room", op: "links", room: "target" })
intercom({ action: "room", op: "unlink", room: "target", sourceRoom: "source" })
```

Forwarded entries keep their id (dedupe), carry `origin` and stop after 4 hops. CLI:
`gentle-intercom room link target --source-room source --level decide`. In the TUI, `/gi-rooms`
opens the rooms overlay: `n` in the room list joins or creates a room (the first join creates
it, creator admin); Enter opens the selected room; plain text posts a message, `p: topic | text`
proposes, `d: topic | text` adopts a decision, `leave` leaves the room; as a room admin,
`g: participant level` grants, `x: participant` revokes and `acl` shows or hides the ACL panel.
CLI room ops all accept `--name <operator>` (default `human`).

```
╭──────────────────────────────────────────────────────────────────────────────────────╮
│ Rooms                                                                                │
│ ↑/↓ select • Enter open • Esc close                                                  │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ > #design (3 members, last seq 4)                                                    │
│   #ops (1 member, last seq 0)                                                        │
╰──────────────────────────────────────────────────────────────────────────────────────╯

╭──────────────────────────────────────────────────────────────────────────────────────╮
│ #design                                                                              │
│ ↑/↓ scroll • Esc back • Enter send • p: topic | text proposes • d: decides           │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ #1 [message] alice: propongo partir el codec en dos capas                            │
│ #2 [proposal] bob (topic: codec): usar framing v1 con sobre JSON                     │
│ #3 [message] carol (via #ops): en ops ya lo usamos así                               │
│ #4 [decision] alice (topic: codec; replyTo: p1; basis: m1,p1): adoptamos el sobre    │
│ JSON                                                                                 │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ > p: codec | adoptamos el sobre JSON                                                 │
╰──────────────────────────────────────────────────────────────────────────────────────╯
```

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

## Starting the broker when no session is running

The broker exits 5 seconds after the last connected session leaves. Scripts and daemons
running on a host with no live Pi sessions (e.g. a companion daemon serving `/api/rooms`)
can start it on demand with the same spawner and config the extension uses:

```bash
gentle-intercom ensure-broker --json [--timeout-ms <n>]
# {"ok":true} exit 0; on failure {"ok":false,"code":"E_TIMEOUT"|"E_CONNECTION","error":"..."} exit 1
# no session is registered, so the broker is still idle right after

gentle-intercom room acl design --ensure-broker --json
# --ensure-broker works on list, send, ask, inbox, tail, reply and room:
# it ensures the broker before connecting (default timeout 5000 ms)
```

To keep the broker alive between on-demand requests, set
`GENTLE_INTERCOM_BROKER_IDLE_SHUTDOWN_MS` (integer milliseconds >= 1000, default `5000`)
in the environment of the call that starts it; the spawned broker inherits it. A broker
already running keeps its own value (e.g. the 5 s default started by a Pi extension).

### Federated rooms from a daemon (no Pi session on this machine)

```bash
# The host room grants the remote origin, and a Pi gateway session must be room admin there:
#   room grant <room> --participant companion@fed:<fp8-of-this-machine> --level comment
gentle-intercom room list --host gw-session@fed:<fp8-of-host> --as companion --json
gentle-intercom room read design --host gw-session@fed:<fp8-of-host> --as companion --json
gentle-intercom room post design --host gw-session@fed:<fp8-of-host> --as companion --text "hola" --json
gentle-intercom room acl design --host gw-session@fed:<fp8-of-host> --as companion --json
```
This path uses the companion daemon as federated transport and inbox (`POST
/api/federation/inbox`); the daemon needs a configured virtual session
(`intercomFederatedSession`, default `companion`) and the gateway listed in
`intercomGateways`. Offline writes queue in the outbox (`room outbox --json`, `room flush`).
