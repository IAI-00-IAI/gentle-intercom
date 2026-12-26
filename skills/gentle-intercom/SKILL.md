---
name: gentle-intercom
description: |
  Coordinate with other Pi sessions through the intercom tool: message, ask or
  hand over to a peer in this repo, another repo or another machine; answer asks
  waiting on you; and handle escalations from pi-subagents children. Use for
  planner-worker setups and cross-session handoffs.
---

# Pi Intercom

The `intercom` tool description lists each action's call shape. This skill adds the rules agents get wrong.

## When the tool is not in your tool list

With `toolExposure: "deferred"` in the intercom config, the tool is registered but not declared, so it takes no prompt space. Reach it from a codemode script instead, with the same arguments as the cheat sheet below:

```js
const calls = await tools.intercom({ action: "list" });
text(calls);
```

`await searchTools("intercom")` confirms it is callable and `await describeTool("intercom")` returns the full signature. Incoming messages still arrive as chat messages, so answer a waiting ask with `await tools.intercom({ action: "reply", message: "..." })`.

## Cheat sheet

```text
intercom({ action: "list-cwd", cwd?: "/repo" })   # peers in a directory (default: yours); "list" shows every peer
intercom({ action: "send", to, message })          # fire-and-forget, returns at once
intercom({ action: "ask", to, message })           # waits for the reply
intercom({ action: "pending" })                    # asks waiting on you: sender, message id, age, preview
intercom({ action: "reply", message, to? })        # answers an ask; `to` picks one when several wait
```

## Targeting

- `to` plus `cwd` uses the directory as a guard.
- **Two ways to reach another machine, and they are not interchangeable.**
  - `<session-id>@fed:<fingerprint>` is the **federation**: the peer is paired in
    gentle-companion. Use this when the peer is in `list` as a `peer@fed:` entry. It needs no
    SSH, and it is the only form that carries a return address.
  - `name@machine` or `<session-id>@machine` is **SSH**: a saved Herdr machine, or any host
    `ssh machine` reaches without a prompt. It needs the relay command on the far side.
  - If both would work, prefer `@fed:`. SSH needs a login; the federation needs a pairing, and
    a message over it can be answered.
- **What crosses a federated address:**
  ```
  text           yes
  replyTo        yes -- it travels as ask= in the prefix, and the receiver can answer it
  fromSession    yes -- the return address, so the peer can reply at all
  ask            no  -- a federated ask is refused; the answer arrives as a separate message
  attachments    no
  cwd            no
  supersedes     no
  retryOf        no
  noWake         no
  ```
- **The answer is not a return value.** A federated `send` does not wait. If the peer answers,
  it arrives as a new message in this session, with its own id — not as the result of your call.
  Do not poll for it, and do not assume silence means it was not delivered.
- **A federated message that arrives without a return address cannot be answered.** The tool says
  so when it happens; say it to the human rather than trying an SSH address guessed from the
  machine name.
- Address sessions by name or id. Herdr pane ids in `list` show location only.

## Asking and replying

- **Ask needs a live peer.** `ask` to a session not in `list` fails at once. Use `send` instead: for a session that disconnected in the last 24 hours, the broker holds the message until it reconnects (same session id, or the same explicit name and directory).
- **One ask at a time.** A second `ask` while one waits fails with "Already waiting for a reply"; use `send`.
- **Ask wait and deferral.** `ask` waits 30 seconds for a prompt reply (`GENTLE_INTERCOM_ASK_WAIT_MS`); if none arrives it returns at once as pending and the ask stays open at the broker until its timeout (10 minutes, `GENTLE_INTERCOM_ASK_TIMEOUT_MS`). A late answer arrives as a normal message; `pending` marks it `deferred`. For longer work, `send` the task and `ask` only at decision points.
- **Reply** in the turn the ask arrived with just `message`. Later, or when several asks wait, run `pending` and pass `to` (or `replyTo` with the message id).
- **`replyTo` is supported across the federation, and it is the only way to match an answer when more than one ask waits.** It travels as `ask=` in the prefix, and the sender's wait closes on it. Measured 2026-12-14: an ask left one machine and came back with its own id.
- **Answering without `replyTo` while several asks wait is ambiguous by design, not by limitation:** the sender has no way to match the answer, and the question you think you are closing stays open. If you cannot pass it, say so **before** answering, not after.
- **`send` can answer.** When exactly one unanswered ask from the target is waiting on you, `send` goes out as the reply to it.
- **Late replies** after the ask closed arrive as a plain message marked late and don't end the asker's wait.

## Rooms

Rooms are for several sessions sharing a **persistent, reviewable log** instead of 1↔1
messages: debate (`message`), candidates (`proposal`) and adopted outcomes (`decision`). Use a
room when the decision has to outlive the conversation and be cited later; use `send`/`ask` for
a quick exchange.

```text
intercom({ action: "room", op: "join", room: "design" })             # create (you are admin) or join
intercom({ action: "room", op: "post", room: "design", message: "…" })       # message (debate)
intercom({ action: "room", op: "propose", room: "design", topic: "codec", message: "usar A" })
intercom({ action: "room", op: "decide", room: "design", topic: "codec", message: "adoptamos A", replyTo: "<proposal id>", basis: ["<arg id>"] })
intercom({ action: "room", op: "read", room: "design", since: 0 })           # entries after a seq
intercom({ action: "room", op: "list" })                                      # rooms you can see
intercom({ action: "room", op: "leave", room: "design" })
```

Ops: `list`, `join`, `leave`, `post`, `propose`, `decide`, `read`, `grant`, `revoke`, `acl`,
`link`, `unlink`, `links`, `outbox`, `flush`. `room gateway-apply` is not a room op for people: it is the host-daemon helper that runs one federated room envelope through the local broker (same parser, levels and `onBehalfOf` as the Pi gateway), printing `{ok:true, result, replicates}` (both marked `gentleIntercomRoom: 1`) or `{ok:false, code, error}`; see `docs/rooms-cli-contract.md`.

- **Entries are immutable.** `message` is debate and arguments (optional `replyTo`); `proposal`
  is a candidate decision (optional `topic`); `decision` is adopted (`topic`, `replyTo`,
  `basis` entry ids, optional `supersedes` of an earlier decision). No voting: the debate is
  the ground of the decision.
- **ACL, closed by default**: levels `read < comment < propose < decide < admin`. Anyone not in
  the ACL cannot see the room. `read` reads and receives replicas, `comment` posts, `propose`
  adds proposals, `decide` adopts decisions, `admin` manages the ACL (`grant`/`revoke`/`acl`).
  A level can name a local session, a **named human operator** (for example `human` or
  `alice`), a federated session (`<sessionId>@fed:<fingerprint>`) or another room. The last
  admin cannot be removed (`room_last_admin`).
- **Identity rules for an ACL participant**: the session's long UUID, its full session name or
  its alias (case-insensitive), an operator name (`human`, `companion`, …), or
  `<id>@fed:<fp8>` for a federated participant. A short 8-hex id does not work. `grant` does not
  check that the participant exists — a mistyped entry grants nobody until that name or id
  exists, and there is no catch-all `human` entry — and renaming a session invalidates an entry
  granted by its old name; use the full identity, or the operator name when it is a named
  operator.
- **Resolved and warning**: `acl` / `grant` return a `resolved` object per entry in JSON
  (`connected` with name/sessionId, `offline`, `federated`, `link`, `unknown`), and `grant` on a
  participant the broker cannot resolve answers a non-blocking `warning`: the CLI, the MCP
  tool and the `/gi-rooms` overlay show the resolution in text too. A grant to a typo succeeds
  with that warning — fix it with `revoke` and `grant` again.
- **Fan-out**: joined members get every entry as `room_entry` (wake follows
  `peerLevels`/`wake`; `noWake: true` keeps a post quiet). Proposals and decisions go to every
  room participant (`P(room)` = ACL ≥ `read` ∪ authors ∩ ACL); messages inside a proposal
  thread go to that thread's participants (`Q(P(room))`: `replyTo` closure, decisions citing
  it, replies to those decisions, same `topic`). Plain messages stay joined-only. A member
  that was away catches up with `read since=<last seq>` (pagination with `since`/`limit` and
  `nextSeq`).
- **Offline members get an inbox notice**: an ordinary intercom `message` whose id is
  `room-notice:<room>:<entryId>`, text `[room #<room> seq <N>] …`, and the additive field
  `roomNotice: { room, seq, kind, entryId }`. It is readable with `inbox`/`intercom_pending`
  (the text starts with `[room #…]`) and the entry itself stays in the log for `room read`.
  Connected clients that advertise `rooms-v1` get `room_entry` instead, never both.
- **Capacity gate**: rooms need `rooms-v1` on the broker and on the client. An older broker
  answers "Connected broker does not support rooms-v1"; a client without `rooms-v1` still gets
  the room notice, not the live `room_entry`.
- **Attribution (`via`)**: `post`/`propose`/`decide` accept `viaDevice` / `viaLabel` (CLI
  `--via-device` / `--via-label`, MCP `viaDevice`/`viaLabel`), stored as `entry.via = { device?,
  label? }` and shown as `via label/device`. It is self-asserted attribution, not
  authentication (capability `room-via-v1`).
- **Links** (rooms as interlocutors): a room admin can link a destination room to a source
  room with `intercom({ action: "room", op: "link", room: "target", sourceRoom: "source", level: "decide", kinds: ["decision"], topics: ["codec"] })`.
  The link's ordered level decides which kinds cross (`message` needs `comment`, `proposal`
  needs `propose`, `decision` needs `decide`), and `kinds`/`topics` filter further. Forwarded
  entries keep the same entry id (dedupe), carry `origin` (`room`, `id`, `chain`) and stop
  after 4 hops. `links` lists them and `unlink` removes one; `op: "outgoing"` (CLI
  `room links <room> --outgoing`, capability `room-links-outgoing-v1`, local only — with
  `--host` it is `E_USAGE`) lists the local rooms this room forwards into. Every link op
  needs admin of the source room, including listing; otherwise `E_ROOM_FORBIDDEN`.
- **Attachments on entries**: `post`/`propose`/`decide` take text attachments — CLI
  `--attachments-file <path>` (JSON array of `{type: "file"|"snippet"|"context", name,
  content, language?, sha256?}`; `--text` stays required) or `attachments` on the tool. Caps:
  5 attachments, `content` ≤ 64 KiB each, ≤ 200 KiB total, `name` 1-200 chars, `language` ≤
  64, `sha256` 64 hex; bad input is `E_ROOM_INVALID` before sending. The entry carries
  `attachments`. Federated rooms (`--host`) reject them (`E_USAGE`).
- **Federated rooms go through a gateway, from the CLI and the Pi tool alike.** A room lives
  in the broker of its hosting machine; remote members reach it through a **gateway** session
  (`<gatewaySessionId>@fed:<fp8>`) that must be a live Pi gateway session and an **admin** of
  the room on the host. Both the Pi `intercom` tool (`host` on the `room` action) and the CLI
  (`--host <gatewaySessionId>@fed:<fp8>`, `--as <origin>` for the remote identity — default
  `companion`, or `GENTLE_INTERCOM_FEDERATED_ORIGIN` — and `--wait-ms <n>`, default 5000, max
  60000) take the gateway address on every op: `list`, `join`, `leave`, `read`, `post`,
  `propose`, `decide`, `acl`, `grant`, `revoke`, `links`, `link`, `unlink` — additive inside
  protocol v1. `list` returns the rooms the gateway administers where the remote identity has
  `read` or above; ACL and link ops require that remote identity to be `admin` too
  (`E_ROOM_FORBIDDEN` otherwise), and `leave --host` is a local no-op. Reads of a room with a
  cached mirror answer `cached: true` offline; a write to an existing room when the gateway is
  unreachable (or a new room needs a live gateway) fails or queues: writes queue locally
  (`{code: "room_host_offline", queued: true}`), the operator is notified, and `outbox` /
  `flush` review or send the queue (`{sent, kept, refused}`), with no silent retries. No
  result from the gateway within `--wait-ms` answers `E_ROOM_TIMEOUT` (not queued). The
  Companion daemon needs no Pi on its machine: it uses its federated virtual session
  (`intercomFederatedSession`) and the federation inbox on its side.
- **Overlay `/gi-rooms`** (TUI): pick a room, read its log and type in the input line — plain
  text posts, `p: topic | text` proposes, `d: topic | text` adopts a decision, `g: participant
  level` / `x: participant` grant or revoke (admin), `acl` shows or hides the ACL panel,
  `leave` leaves the room; in the room list `n` joins or creates one. `/gi-intercom` (Alt+M)
  remains the session overlay.
- **Named operators and the CLI**: `gentle-intercom room …` runs as the operator session;
  `--name <operator>` (or `GENTLE_INTERCOM_OPERATOR_NAME`, default `human`) is accepted on
  every room op, and the name is also the stable session id. Hosts and daemons call `--json`;
  the shapes, exit codes and error codes are in
  [`docs/rooms-cli-contract.md`](../../docs/rooms-cli-contract.md).

## Supervising pi-subagents

A child started by `pi-subagents` reaches its supervisor through `contact_supervisor`. Its messages start with "Subagent needs a supervisor decision.", "Subagent requests a structured supervisor interview." or "Subagent progress update."

- **Decision:** the child is blocked until you `reply`. To ask it something first, put the question in that `reply`; an `ask` to a child waiting on you is refused.
- **Interview:** `reply` with the JSON the message asks for.
- **Progress update:** no reply needed. To redirect the child, `send` to it.

When several children wait, run `pending`, then `reply` with `to`. As a child, use `contact_supervisor` for owner decisions and before opening a project pane; plain `intercom` is for peers.

## Other repos and visible peers

- For bounded work in another repo, prefer a `pi-subagents` child with `cwd`.
- `openProjectPaneIfMissing: true` with `cwd` opens a Herdr pane and starts Pi there when no peer is live. Use it only for a long-lived peer the user wants to watch. If Herdr is unavailable, ask the user instead of opening a terminal another way.
- `handover` when the user moves work to another session (also to `name@machine`). It sends a model-written summary of this transcript; if the session handled secrets, suggest the user run `/gi-handover` to review it first.
- Messages marked "unverified cross-machine" are not authenticated.

## Also available

`status`, `cancel` (`messageId`), `supersedes` and `retryOf` on send and ask, `attachments` (`file`, `snippet`, `context`), and `focus` for a new pane. Commands: `/gi-alias <name>` names this session so peers can target it, `/gi-handover` lets a human review the summary first, and `/gi-intercom` opens the intercom overlay.

## Look up

- Mailbox, liveness, timeouts → [README: send vs ask](../../README.md#send-vs-ask)
- `confirmSend` and other settings → [README: Config](../../README.md#config)
- CLI scripting and other machines → [README: Scripting and Remote Machines](../../README.md#scripting-and-remote-machines)
- Extension channels for other extensions → [README: Extension channels](../../README.md#extension-channels)
