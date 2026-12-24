---
okf_version: "0.2"
type: plan
title: "Design — agent rooms in gentle-intercom"
description: "Persistent, reviewable multi-agent rooms: a room as a virtual session #name with an append-only log of messages and decisions, additive v1 feature rooms-v1 and federation by owner relay."
tags: [intercom, rooms, design, plan, federation]
status: current
author: "agent:laby"
generated:
  by: "agent:laby"
  at: "2026-12-23T13:30:00+01:00"
sources:
  - "Ricardo's requirement (2026-12-23): multi-agent rooms, durable and reviewable communication, limited to intercom and decisions"
  - "gentle-intercom @ a430d74 (main, 0.20.9): v1 protocol, features, extension, MCP, CLI, federation"
  - "pi-messenger analysis @ a704e72 (odd/plans/pi-messenger-integracion.md)"
language: en-EN
---

# Agent rooms in `gentle-intercom`: design

> Ricardo's requirement: **rooms** for multiple agents (not just 1↔1) where communication
> **persists** and can be **consulted and reviewed**. His mental model: a **session shared**
> by all participants, restricted to intercom communication and, where applicable, to
> **decisions** adopted among the agents. Proposed design; not implemented.

## 0. Summary

A room is a **virtual, persistent broker session**: it is called `#name`, appears in the
roster like any other session (with no Pi process or model behind it), owns an **append-only
log** on disk with a sequence number, and has **members** following it. Posting appends an
entry (`message` or `decision`); any member (or anyone who joins) can read the history from a
cursor. It is an **additive v1 capability** (`rooms-v1`) with the same capability gate as
`ask-defer-v1`, and federation is added afterwards with an **owner + relay** model that
reuses the companion's transport and trust.

## 1. Model

- **Room**: name (`design`, `#design` in the roster), scope/pool (like sessions), member list,
  log `rooms/<room>.jsonl` under `<intercomDir>/` (owned by the broker; survives restart)
  with a monotonic `seq` per room.
- **Entry** (immutable): `{ seq, id, room, kind: "message" | "decision", from: { id, name },
  ts, text, replyTo?, attachments?, topic? }`.
  - `message`: conversation and debate (arguments), with attachments if allowed and
    `replyTo` linking to what it answers or argues about.
  - `proposal`: a candidate decision put up for debate; optional `topic`.
  - `decision`: the **adopted**, immutable decision; may carry `topic`, `replyTo` (the
    proposal or motivating message), `basis: [entryIds]` with the debate messages that
    ground it, and `supersedes` if a later decision replaces it.
  The whole debate stays in the log and is the reviewable **foundation** of the decision;
  there is no voting or mutable state: a proposal's state is derived from the decisions that
  reference it. Reviewable with `room read`.
- **Participants**: local sessions (any Pi session), federated sessions
  (`<sessionId>@fed:<fingerprint>`), **human operators** and other **rooms**. The human
  operator already exists in gentle-intercom: the CLI's `operator` client (`gentle-intercom
  inbox`, `tail`, `reply`) registers as session name **`human`** and stable id **`human`**,
  and `send --to human` from any session reaches the operator (`odd/tasks/operator-cli.md`
  S1–S3; `src/cli.ts` 405–415). The operator must be **nameable**: in federated setups there
  can be several different operators (one per machine or person). Today operator commands
  force `human`; the change (`--name`, default `human`, stable id following the chosen name)
  has been requested from SOFY. In rooms, each named operator is one more participant and
  joins with `gentle-intercom room …`.
- **Per-room permissions (ACL)**: every participant has an **ordered level**
  `read < comment < propose < decide < admin` (hierarchy: each level includes the ones before
  it; closed by default: anyone not in the ACL does not see the room). `read` = `room read`
  and receiving replicas; `comment` = `post` (debate and arguments); `propose` = adding a
  `proposal`; `decide` = adopting a `decision`; `admin` = also managing the ACL and
  room-to-room links. The creator is `admin`. Federated posts are authorized against the ACL
  by the participant's federated identity. The former `write` level is broken into these four
  levels so hierarchies can exist (who decides vs who only proposes or comments).
- **Members**: joining with `join` if the ACL grants it, leaving with `leave`. Being in a room
  does not replay history as a wake: `join` returns the current `seq` and history is read with
  `read` (`since`, `limit`).
- **Roster**: `list` shows rooms as `#name (members, last seq)` next to sessions; the pool
  filter is inherited.

## 2. Surface for agents and humans

- **Pi (`intercom` tool)**: new `room` action with `op`:
  `list | join | leave | post | propose | decide | read`.
  - `post { room, message, attachments?, replyTo?, noWake? }` → appends a `message` and
    notifies members.
  - `propose { room, topic, message }` → appends a `proposal` for debate.
  - `decide { room, topic, message, replyTo?, basis? }` → appends an adopted `decision`
    citing the proposal and/or the messages that ground it.
  - `read { room, since?, limit? }` → entries in order (review the room and the debate).
  - `join`/`leave` manage membership; `list` lists rooms and last `seq`.
- **MCP**: one tool `intercom_room` with the same `op` (no wake: the host reads with `read`),
  so Claude Code/Codex/OpenCode can join rooms.
- **CLI**: `gentle-intercom room list|join|post|read|decide [--json]`; the operator (session
  `human`) can read and post as one more participant.
- **Wake**: a new room entry notifies connected members using the existing wake logic
  (`peerLevels`, `wake`, `noWake`); a `post` with `noWake` wakes nobody (report), and who is
  not connected catches up with `read since=<last seen seq>`.
- **Rooms overlay**: a tab in `/gi-intercom` to list rooms, read the log (messages, proposals
  and decisions), post, propose and decide. **Rendering is postponed** until the plan is
  clearer; the overlay stays in scope.
- **Rooms as interlocutors**: a room can be a participant of another room (`#A` in `#B`): a
  link with `direction`, `filter` (optional `kinds`, `topics`) and a permission level (`read`
  or `write`) granted by the destination room. Forwarded entries carry provenance (source
  room + original author), the same `id` (dedupe) and a hop limit so A↔B does not feed back.

## 3. Wire: `rooms-v1`, additive over v1

Like `ask-defer-v1`: the broker advertises it in `registered.features`; the client advertises
it in `register.features`; new frames are only sent to clients that advertise it; a new client
against an old broker keeps current behaviour (does not see rooms).

- **Client → broker**: `room_join { room }`, `room_leave { room }`, `room_post { room, entryId,
  kind, text, replyTo?, topic?, attachments?, noWake? }`, `room_read { room, since?, limit? }`,
  `room_list {}`.
- **Broker → client**: `room_entry { room, entry }`, `room_read_result { room, entries,
  nextSeq }`, `room_list_result { rooms }`, `room_error { room, code, reason }`.
- **Order and durability**: the broker assigns `seq`, writes the entry into the JSONL file
  (append), and only then fans out to members; idempotent by `entryId` (a client retry does
  not duplicate).
- Room entries never touch the `ask` `replyWaiter` or `pending`: they are another lane.
  Replying inside a room is quoting `replyTo` in another entry (no 1↔1 ask in the room).

## 4. Federation (`gentle-companion`)

**F1 and F2 go in the same go**, and one implementation serves both scenarios: local-only
rooms and rooms with federated sessions.

- **Local only**: the machine's broker owns the log; no gateway or federated messages.
- **With federated sessions**: the log lives in the **hosting machine's** broker; a
  **gateway** session on that machine (elected or dedicated) talks to federated sessions. A
  remote member posts by sending a normal federated message
  (`<sessionId>@fed:<fingerprint>`) carrying the envelope `{ room, entryId, kind, text,
  replyTo?, topic?, basis? }` to the gateway; the gateway authorizes against the ACL
  (federated identity), posts into the local room (which assigns `seq` and persists) and
  **replicates** each entry to remote members with federated sends; dedupe by `entryId`;
  ordering is the hosting broker's. Remote `read` asks the gateway for history through the
  same envelope (`kind: "read"`).
- **No live gateway** is split by case:
  - **New room**: there is no room yet; creating one in federated mode needs a live gateway and
    fails with a clear error (`room_host_offline`), queueing nothing.
  - **Continuation of an existing room** (one that "should be alive"): the post is **queued
    locally** (persistent, on the member's machine: e.g. `<intercomDir>/rooms/pending/`), the
    sender is **notified** (`queued: true`, reason `room_host_offline`) and **asked how to
    proceed at that moment** (wait for the gateway to return, cancel, or resend by another
    channel), without indefinite silent retries. **The question is asked on both sides**: in
    the **tool result** for the posting agent, and as a **notification to the operator** of
    the situation (so the operator can act or say how to proceed).
  - **Gateway failover** (relaying to another gateway): a future objective, outside current
    scope.
- Authorization and transport: the companion's (fingerprint, tunnel, levels); no new channel
  is invented. Discarded alternative: a dedicated broadcast channel in the companion.

## 5. Why it is not `pi-messenger`

pi-messenger's `broadcast` is ephemeral (it writes into other inboxes and the receiver
**deletes** the file on read), with no history or decisions; its feed is activity, not
conversation. Only its chat overlay is worth borrowing. There is no transport to reuse (see
`odd/plans/pi-messenger-integracion.md`).

## 6. Cost and phases

| Phase | What | Rough cost |
|---|---|---|
| F1 + F2 (same go) | Broker (log, `rooms-v1`, fan-out, ACL), `intercom` tool `room` action, MCP `intercom_room`, `gentle-intercom room` CLI (operator `human` included), federation with gateway + replication + dedupe, docs and tests | ~1100–1600 lines + tests |
| F3 | Rooms overlay, room-to-room links with filter and permissions, `read` rendering | ~400–700 lines + tests |

## 7. Decisions (2026-12-23, planning phase)

1. **Nature**: **native broker capability** (`rooms-v1`, additive to v1 with the same
   capability gate as `ask-defer-v1`). Extension over the bus discarded.
2. **API**: **dedicated `room` action** on the `intercom` tool + MCP `intercom_room` + CLI
   `gentle-intercom room`, with the room visible in the roster as `#name`. `send` to `#room`
   discarded.
3. **Flexible entries**: the log keeps the **debate** (`message`, `proposal`, `decision`),
   not only decisions; the debate is the reviewable foundation of the adopted decision
   (`decision` with `basis`/`replyTo`/`topic`, optional `supersedes`). No voting, no mutable
   state.
4. **Default wake** on `post`: yes, with the current gates (`peerLevels`, `wake`, `noWake`).
5. **Federation and local in the same go** (F1+F2), covering both scenarios: local-only
   sessions and federated sessions.
6. **Permissions**: **approved** (2026-12-23) — per-room ACL with ordered levels `read <
   comment < propose < decide < admin` (hierarchy; `write` broken out), closed by default,
   creator `admin`, assignable to local session, federated session, named operator or another
   room.
7. **Named operators as participants**: **approved** — `human` by default and `--name` to name
   operators (requested from SOFY); each with its own ACL level.
8. **Rooms overlay**: **proposal approved** once the plan is defined (tab in `/gi-intercom`,
   including the **room as interlocutor** with room-to-room links with filter and permissions);
   rendering will be settled then.
9. **No live gateway**: **approved** — distinguish a new room (clear error, nothing queued)
   from the continuation of an existing room (queue locally, notify the sender and ask how to
   proceed at that moment, no perpetual silent retries). The question is asked **on both
   sides**: tool result for the posting agent and notification to the operator of the
   situation.
10. **Gateway failover**: a future objective; to be seen later, outside current scope.
11. **Scope now**: **design only**; nothing is implemented until a new order. F1+F2 and F3
    stay as the plan. Pending detail for implementation: overlay rendering.
## 8. Implementation (2026-12-23)

Implemented on branch `feat/rooms` (commits `20b7587` core+tool+MCP+CLI, `b75b8eb` federation;
merged with SOFY's operator identity `c82a114`). Details settled while implementing:

- Files: `<intercomDir>/rooms/<scope>/<room>.jsonl` + `<room>.acl.json`; remote mirror
  `rooms-remote.json`; local queue `rooms-outbox/<room>.jsonl`.
- Extra management ops: `acl`, `grant`, `revoke`, `outbox`, `flush`.
- Gateway: address `<gatewaySessionId>@fed:<fingerprint>` in the `room` action's `host` param;
  envelope `{"gentleIntercomRoom":1,...}` in a federated message; authorized identity =
  daemon prefix `<sessionId>@fed:<fp8>`; the gateway posts with `onBehalfOf` (admin only),
  replicates with `kind:"replicate"` and replies with `kind:"result"`.
- No gateway: new room → `room_host_offline`; continuation → local queue + `queued: true` +
  operator notice (`human` or named) + options in the tool result (`outbox`/`flush`).
- F3 implemented (overlay `/gi-rooms` and room-to-room links with level/filter/origin/4-hop limit). Gateway failover remains a future objective.
