---
okf_version: "0.2"
type: Reference
title: "CLI room contract (for hosts and daemons)"
description: "Stable JSON shapes, exit codes, operator identity, environment, pagination, federation limits and push behaviour of the gentle-intercom room CLI, for the companion daemon and any non-TUI consumer."
tags: [intercom, rooms, cli, contract, reference, companion]
status: current
author: "agent:laby"
generated:
  by: "agent:laby"
  at: "2026-12-23T18:00:00+01:00"
sources:
  - "src/cli.ts (room command, reportFailure, operator identity from SOFY c82a114)"
  - "src/broker/client.ts RoomReply shapes and src/broker/broker.ts room handlers"
language: en-EN
---

# CLI room contract (for hosts and daemons)

Answers the six questions raised by ORQ/CODY for the companion rooms UI.

## 1. Invocation, environment and operator identity

- Binary: package bin **`gentle-intercom`** (trampoline `src/cli.mjs`; needs the package's `tsx`, i.e. an installed package or a clone with `npm install`). From a clone: `node src/cli.mjs room …` in the package directory.
- The CLI talks to the **local broker** and does not start it; it must be running (any Pi session with the extension starts it).
- `PI_CODING_AGENT_DIR` must be the **same agent dir** as the Pi sessions (default `~/.gentle-shell/agent`); `GENTLE_INTERCOM_SCOPE_ID` must match the sessions' pool when pools are used. `HOME` only matters when `PI_CODING_AGENT_DIR` is unset.
- Operator identity: `--name <operator>` or `GENTLE_INTERCOM_OPERATOR_NAME` (default `human`), 1–64 chars of `[A-Za-z0-9._-]`; the name **is also the stable session id**. Room commands are operator commands and use it (plain `list` has no stable id); **`--name` is accepted on every room op** (list/join/leave/post/propose/decide/read/grant/revoke/acl/link/unlink/links/outbox/flush).
- **Concurrency**: two live CLI processes with the same operator name collide — the second registration is refused because the id is held by the live first process (the broker answers a held-session error; the CLI reports a connection failure with code `E_CONNECTION`). `inbox --wait` holds the name for its whole window; a short `room …` call holds it only for that invocation.
- **Recommendation for the daemon**: give it its own identity, e.g. `--name companion` (or `GENTLE_INTERCOM_OPERATOR_NAME=companion`), so it never collides with a human terminal using `human`; one name per daemon instance. All room commands are one-shot (connect, run the op, disconnect).

## 2. JSON contract (`--json`)

Every command prints one JSON object per invocation when `--json` is passed.

**Success** `{ "ok": true, ... }`:

| Op | Extra fields |
|---|---|
| `room list` | `rooms: [{ room, members, lastSeq }]` |
| `room join` / `room leave` | `room`, `seq?` (last seq after join) |
| `room post` / `propose` / `decide` | `room`, `seq`, `entry` (the appended entry), `entryId` |
| `room read` | `room`, `entries: RoomEntry[]`, `nextSeq` |
| `room grant` / `revoke` / `acl` | `room`, `acl: [{ participant, level }]` |
| `room link` / `unlink` / `links` | `room`, `links: [{ from, level, filter? }]` |
| `room outbox` | `outbox: [{ room, host, envelope }]` |
| `room flush` | `sent`, `kept` |

**Error** `{ "ok": false, "code": "E_…", "error": "<human message>", "reason"?: "timeout" }` — `code` is always present on room failures:
broker codes `E_ROOM_FORBIDDEN`, `E_ROOM_INVALID`, `E_ROOM_NOT_FOUND`, `E_ROOM_REF`, `E_ROOM_DUPLICATE`, `E_ROOM_LAST_ADMIN`, `E_ROOM_REFUSED`, `E_ROOM_UNSUPPORTED`; CLI codes `E_USAGE`, `E_CONNECTION`, `E_INVALID`.

**Exit codes**: `0` success; `1` failure (usage, connection, room refusal/error; `room flush` returns 1 when anything kept); `2` ask timeout (not used by `room`).

**Attribution (`via`)**: `room post|propose|decide` accept `--via-device <device>` and/or
`--via-label <label>` (1–120 chars each, no control characters); the entry then carries
`via: { device?, label? }` in `room read` and the ack `entry`. Without flags the entry has no
`via` (console default). The broker advertises `room-via-v1`; an older broker ignores the field.

## 3. Federated rooms

- `room list` and every CLI room op are **local** to this broker and scope (rooms granted to the operator in the ACL). Federated rooms are **not** listed.
- Federated room ops need the gateway address (`host: "<gatewaySessionId>@fed:<fp>"`) and are implemented **only in the Pi extension `intercom` tool**; they rely on federated reply envelopes arriving at the Pi session's input handler. A standalone CLI or MCP server cannot receive those envelopes today, so the CLI has no `--host`. A companion daemon that needs federated rooms must bridge through a Pi session (or wait for a daemon-side listener, not built).
- `room outbox`/`room flush` act on the local outbox file written by the extension when a federated gateway was unreachable; `flush` resends via the companion daemon (best effort, no reply confirmation).

## 4. Pagination

`room read <room> --since <seq> --limit <n> --json` returns entries with `seq > since` (default 0, `limit` default 50, max 200) and `nextSeq` (last assigned seq in the room). Continue with `--since <last entry seq>`; `nextSeq` tells whether anything remains (`lastSeq > last entry seq`).

## 5. Push

There is **no push to non-members**. The broker sends `room_entry` only to joined members whose client advertised `rooms-v1` (Pi extension sessions). CLI and MCP get nothing pushed: the daemon polls `room read --since <cursor>`. `room join` returns the current `seq` (cursor to start from) and adds the operator to fan-out; `room leave` removes it.

## 6. Room notices (inbox)

A targeted participant that is offline (or connected without `rooms-v1`, as the CLI and MCP
are) receives the room notice as an **ordinary intercom `message`**:

- structure: a normal `message` frame/event whose `message` has id
  `room-notice:<room>:<entryId>`, `content.text` like
  `[room #design seq 12] message from bob (replyTo: p1): hola`, and the additive field
  `roomNotice: { room, seq, kind, entryId }`. `from` is the author's session info when
  connected, otherwise a synthetic `<author>` session. `noWake` is preserved.
- how to read it: CLI `inbox`/`tail` (`--json` gives `{from,id,text,replyTo?}`; the text starts
  with `[room #…]`), MCP `intercom_pending` (text includes the prefix), a Pi session gets it
  as an incoming message; the entry itself stays in the room log for `room read --since`.
  Offline notices are persisted per scope in `<intercomDir>/room-notices/` for 24 h and
  flushed once when a session with the target id or name registers.
- who gets what: proposals and decisions → every room participant (ACL ≥ read ∪ authors ∩
  ACL); messages in a proposal thread → thread participants; plain messages → joined members
  only. Connected `rooms-v1` participants get `room_entry` instead, never both.

## 7. Room ACL participant identities

- A local session matches an ACL entry by its full `SessionInfo.id` (long UUID) or its full
  `SessionInfo.name` (session name/alias), case insensitive. The short 8-character id shown by
  `list` is not an ACL identifier.
- CLI operators register with `id = name = --name` (or `GENTLE_INTERCOM_OPERATOR_NAME`,
  default `human`), so granting `human` (or the chosen operator name) targets that shell
  operator.
- `grant` does not validate existence: any non-empty string is stored. A typo or an id of a
  session that no longer exists is a dead entry; there is no implicit "human" bucket.
- Federated participants use `<sessionId>@fed:<fp8>` (8-hex daemon fingerprint prefix), the
  identity verified by the gateway that relays the entry.
- Matching happens by id or name when the ACL is consulted: renaming a session (changing its
  alias) invalidates an entry granted by the old name; an entry granted by the stable session
  id keeps matching.

### Resolved ACL entries (additive output)

`room acl`, `grant` and `revoke` keep the wire frame unchanged (`room_acl_result { requestId,
room, acl: [{ participant, level }] }`) and enrich the output client-side against
`listSessions()`:

- **JSON** (`--json`, tool `details`): every `acl` entry adds
  `resolved: { status: "connected" | "offline" | "federated" | "link" | "unknown", name?: string, sessionId?: string }`:
  - `connected`: matched a live session by full id or full name (case-insensitive), with
    `sessionId` and `name` when the session has one;
  - `offline`: a full session UUID (8-4-4-4-12 hex) that no live session has — dead entry or
    offline session;
  - `federated`: `<sessionId>@fed:<hex>`; `link`: `#room`; `unknown`: anything else (name of an
    offline session, typo, offline operator name).
  Without a roster (old client, `listSessions` failed) roster-dependent entries are `unknown`
  and nothing fails. `grant` adds top-level `warning?: string` when the granted participant
  matches no connected session and is not `@fed:`/`#room`; the grant still succeeds (text mode
  prints the warning to stderr).
  Shape: `{ ok: true, room, acl: [{ participant, level, resolved }], warning? }`.
- **Text** appends the resolution to each line: `bob: comment (connected as "bob")`,
  `<uuid>: read (no connected session; dead entry or offline session)`,
  `x@fed:ab12: read (federated)`, `#ops: comment (linked room)`,
  `typo: read (does not match a connected session or known operator)`.

### Starting the broker from a companion daemon

The CLI does not start the broker unless asked. For on-demand use:

- `gentle-intercom ensure-broker --json [--timeout-ms <n>]` — calls the packaged
  `spawnBrokerIfNeeded` with the loaded config (`brokerCommand`/`brokerArgs`,
  `PI_CODING_AGENT_DIR`), waits up to `--timeout-ms` (default 5000) for the socket, and
  prints `{"ok":true}` (exit 0) or `{"ok":false,"code":"E_TIMEOUT"|"E_CONNECTION","error":"..."}`
  (exit 1). No session is registered; concurrent callers share the spawn lock.
- `--ensure-broker` on any of `list`, `send`, `ask`, `inbox`, `tail`, `reply`, `room`
  ensures the broker before connecting, with the same JSON error codes on failure.
- `GENTLE_INTERCOM_BROKER_IDLE_SHUTDOWN_MS` (integer ms >= 1000, default 5000) sets the
  idle shutdown delay of the broker started with that environment. A broker already
  running keeps its own delay.

## Federated rooms from the CLI

`room` ops gain an optional gateway address `--host <gatewaySessionId>@fed:<fp8>`, an origin
session id `--as <origin>` (default `companion`, or `GENTLE_INTERCOM_FEDERATED_ORIGIN`;
1–64 of `[A-Za-z0-9_-]`) and `--wait-ms <n>` (default 5000, max 60000). The origin must be
the companion daemon's virtual federated session (`intercomFederatedSession`): the CLI
sends via the daemon federation transport with `fromSession=<origin>` and waits for the
result on the daemon inbox (`POST /api/federation/inbox` with `{session, waitMs}`, long-poll
cap 30000, draining `{messages:[{text, raw envelope JSON, fromSession?, peer, label?}]}`).
Results are only accepted when `peer` matches the gateway fingerprint and `fromSession`
matches the gateway session; `replicate` envelopes seen while waiting update
`rooms-remote.json`.

With `--host`, every JSON shape keeps the local fields and adds `host` and `federated: true`:

- `room list --host` → `{ok:true, host, federated:true, rooms:[{room, host, level, federated:true}]}`
  (rooms the gateway administers where the origin identity has `read` or above).
- `room join|read|post|propose|decide`: local shapes (`{ok:true, room, entries, nextSeq}` /
  `{ok:true, room, seq, entry, entryId}`); `entry.from` is `<origin>@fed:<fp8>`. `leave
  --host` is a local no-op `{ok:true, room, host, federated:true}` (no persistent remote
  membership).
- `room acl|grant|revoke --host`: `{ok:true, room, host, federated:true,
  acl:[{participant, level, resolved:{status, name?, sessionId?}}], warning?}` (resolved
  against the host roster; `warning` only on `grant` of an unknown participant).
- `room links|link|unlink --host`: `{ok:true, room, host, federated:true, links:[...]}`.

ACL and link ops require the remote identity to be `admin` in the room ACL (and the gateway
session to be admin on the host). Failures exit 1 with `{ok:false, code, error, ...extra}`:

- gateway unreachable/refused delivery: writes (`post/propose/decide`) queue in
  `rooms-outbox` (record with `host`, `origin`, envelope) and return
  `{code:"room_host_offline", queued:true, room, host, requestId, error}`; reads of a room
  with a matching mirror return `{ok:true, cached:true, room, host, entries, nextSeq}`
  (exit 0) or `{code:"room_host_offline", room, host, error}` without mirror; other ops
  return `room_host_offline` without queue.
- gateway result `ok:false`: `code` from the gateway (`E_ROOM_FORBIDDEN`, `E_ROOM_INVALID`,
  `E_ROOM_REFUSED`, `E_ROOM_LAST_ADMIN`, …), `error` = reason.
- no result within `--wait-ms`: `{code:"E_ROOM_TIMEOUT", delivered:true,
  confirmed:false, room?, host, requestId, error}` (not queued); old gateways that ignore
  the new ops end here.
- companion inbox/transport failure: `{code:"E_CONNECTION", ...}`.

`room outbox --json` stays `{ok:true, outbox:[...]}`. `room flush` (with optional
`--wait-ms`) sends each queued envelope with its recorded `origin` (or `--as`/default) and
waits for the gateway result: confirmed `ok:true` → removed, `sent`; definitive gateway
refusal `ok:false` → removed, `refused`; delivery failure/timeout → kept in the outbox.
JSON: `{ok:true, sent, kept, refused}`; exit 0 when `kept==0`, 1 otherwise (JSON still
valid).

### Outgoing links

`room links <room> --outgoing [--json]` lists the local rooms this room forwards into:
JSON `{ok:true, room, links:[{room:"<destination>", level, filter?}]}` (sorted by
destination), text `#<room> -> #<destination> <level>` (plus the filter JSON when set).
Without `--outgoing` the output stays the incoming links `[{from, level, filter?}]`.
`--outgoing` is local only: with `--host` the CLI exits 1 with `E_USAGE` ("outgoing links
are local only"). Removing an outgoing link is the existing destination-side unlink:
`room links <destination> --source-room <room>`.

### Attachments on entries

`room post|propose|decide --attachments-file <path>` reads a JSON array of `Attachment`
(`{type:"file"|"snippet"|"context", name, content, language?, sha256?}`); `--text` is still
required. Validation (same caps as the broker): at most 5 attachments, `content` ≤ 64 KiB
(65536 UTF-8 bytes) each, total ≤ 200 KiB (204800 bytes), `name` 1–200 chars, `language`
≤ 64 chars, `sha256` 64 hex chars. Invalid file/JSON/shape exits 1 with
`{ok:false, code:"E_ROOM_INVALID", error}` before anything is sent. With `--host` it exits 1
with `E_USAGE` ("attachments are not supported in federated rooms yet"). The stored entry
carries `attachments` in `room_read` and in the `entry` of the ack JSON.

### Daemon gateway helper: `room gateway-apply` (F5)

A host daemon without a Pi session can act as the room gateway by running one envelope
through the local broker with the same parser, op/level table, `onBehalfOf` and refusals
the Pi extension gateway uses:

```bash
gentle-intercom room gateway-apply --remote-participant <sessionId>@fed:<fp8> \
  --name <gateway-operator> [--envelope-file <path>]
# input: one room envelope JSON on stdin (or --envelope-file); no prefix, no text wrapper
# --remote-participant is shorthand for --from-session <id> --fingerprint <fp8>
# --name defaults to GENTLE_INTERCOM_OPERATOR_NAME or "companion"
```

`--name` is the broker session acting as gateway; it must be ACL `admin` of the room, and
the remote participant identity is `<from-session>@fed:<fp8>` from the daemon-verified
prefix. Output on stdout is always one JSON object (no `--json` needed):

- exit 0: `{"ok":true,"result":{gentleIntercomRoom:1,"kind":"result","room":...,"requestId":...,"ok":true|false,...},"replicates":[{"participant":"<id>@fed:<fp8>","envelope":{gentleIntercomRoom:1,"kind":"replicate","room":...,"entryResult":...}}]}`
  — `result` is the result envelope to send back to the requester (inner `ok:false` with
  `code`/`reason` is a room refusal, still a result); `replicates` lists every other
  federated ACL participant of a successfully written entry, each with its ready
  `replicate` envelope (empty otherwise).
- exit 1: `{"ok":false,"code":"...","error":"..."}` — nothing to send back. Codes:
  `E_NOT_ROOM_ENVELOPE` (input is not a room envelope; deliver it to the normal inbox),
  `E_ROOM_INVALID` (malformed envelope, not a `request`, or unreadable input),
  `E_USAGE`, `E_ROOM_UNSUPPORTED` (broker without rooms), `E_CONNECTION`.

Replication and the result reply are the daemon's transport: send `result` to
`<from-session>@fed:<fp8>`, and each `replicates[].envelope` to its `participant`, from the
gateway session. Undelivered replies belong to the daemon's own queue; the intercom
`rooms-outbox` is for outgoing requests from a member, not for gateway responses.
