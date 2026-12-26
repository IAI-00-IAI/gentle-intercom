---
okf_version: "0.2"
type: Reference
title: "gentle-intercom protocol and its five defects"
description: "What the broker and the client say to each other, and the five defects found in that contract. Each one with the symptom as observed, the mechanism at file:line, the fix, and the test that fails if it is reverted."
tags: [intercom, protocol, defects, broker]
status: draft
author: "process:sofy-session-01a20924"
outline_by: ORQ
generated:
  by: "process:sofy-session-01a20924"
  at: 2026-12-02T22:00:00+01:00
sources:
  - id: gentle-intercom-810815e
    resource: "gentle-intercom @ 810815e"
    title: "Read and measured on the development host"
  - id: fork-nicobailon-1df51f5
    resource: "pi_intercom/fork-nicobailon @ 1df51f5"
    title: "The attachment fix"
---

# gentle-intercom: protocol and defects

## 0. What is a protocol and what is a name

The package is `gentle-intercom`. **The wire protocol is still `pi-intercom`, version 1.**

```
broker/paths.ts:8    INTERCOM_PROTOCOL_NAME = "pi-intercom"
broker/paths.ts:70   Windows named pipe: \\.\pipe\pi-intercom-<agentDir>
```

Renaming those would stop the running brokers answering the running clients. **That is a
separate decision, taken when the sessions restart.** Anyone reading this must not conclude
the rename was incomplete: **it was deliberately partial.**

## 1. The handshake

A client does not connect to a fixed port. It reads the broker's endpoint from the
intercom directory — a Unix socket path on Linux, a port file when TCP is enabled — and if
none answers it starts one.

What it checks before trusting an existing broker is the health reply:

```
broker/spawn.ts:77   reuse only when the reply carries the expected `protocol` and `version`
```

**A different protocol starts a second broker instead of hijacking the first.** That is
exactly why the §0 rename can coexist with the old channel: the running broker answers
`pi-intercom/1`, and it keeps being reused until the sessions restart.

## 2. The five defects

### 2.1 Reused PID — identity is not a number

**Symptom, as observed.** The broker would not start at all. Not slow, not degraded:
`spawn` found a lock file, asked whether the recorded PID was alive, was told yes, and
concluded a broker was already running. It was not. The PID had been reused by an
unrelated process. The channel did not exist and there was no way to learn that from
inside, because the channel is what would have said so.

**Mechanism.**

```
broker/spawn.ts:213    process.kill(pid, 0)
```

`kill(pid, 0)` answers *"does some process have this number"*. The question was *"is the
process that wrote this lock still the same process"*. Two different questions, and the
instrument answered the first correctly — which is why it looked like it worked.

A second way it lies, found while writing the fix: `kill(pid, 0)` **succeeds on a zombie**
(state `Z`), which has already exited and is only waiting to be reaped.

**Fix.** The lock already stored a PID and a timestamp; it now stores a third line, the
process start time:

```
broker/spawn.ts:274    `${process.pid}\n${Date.now()}\n${processIdentity(process.pid)?.start ?? ""}\n`
broker/spawn.ts:316    const identity = processIdentity(pid);
broker/process-identity.ts:39   processIdentity(pid)  → reads /proc/PID/stat
```

`processIdentity` reads field 22 of `/proc/PID/stat` (start time in clock ticks) and the
state in field 3, rejecting `Z`, `X` and `x`. Locks written by older versions carry no
start time and fall back to the existing age check, so the change is backward compatible.

**The test that fails on revert:** `broker/spawn-lock.test.ts`. It drives the decision
against real lock files and real `/proc` data in both directions — live PID with matching
ticks is **not** stale, live PID with diverging ticks **is**. If the fix reverted to
`kill(pid, 0)`, the second case would report "alive" and the test fails.

### 2.2 The blocked flag with no key

**Symptom, as observed.** After a broker restart, two agents vanished from the channel and
returned only when messaged from outside. They were running, their extension was loaded,
and nothing reported an error.

**Mechanism.** Four lines, and the deadlock is the order between them:

```
index.ts:1675-1676   if (sessionHeldBlocked) return;  ... sessionHeldBlocked = true
index.ts:751         let sessionHeldBlocked = false;
index.ts:1659        sessionHeldBlocked = false;      // only after a SUCCESSFUL connect
```

**The lock opens with a key that requires being inside.** The flag is set when another
process holds the session id, and cleared only after a successful connection — but
reconnection is disabled while the flag is set. With no traffic there is no connection;
with no connection it never clears. **A transient identity conflict became a permanent
absence.**

**Fix.** A 60 s wall-clock deadline, derived rather than chosen:

```
index.ts:942    const backoffMs = [1000, 2000, 5000, 10000, 30000];
index.ts:753    let sessionHeldSinceMs: number | null = null;
index.ts:1652   if (sessionHeldBlocked) { ... blockedSinceMs: sessionHeldSinceMs ... }
```

Under 30 s the reclaim would fire *between* backoff steps; two full ramps of the client's
own backoff let the normal path exhaust its attempts first, and it is anchored to two
liveness beats. **The budget comes from the protocol's own timing, not from a round
number.**

**The test that fails on revert:** `broker/session-reclaim.test.ts`, with `nowMs` injected.
It asserts the decision at 0 s, 30 s and 59 s (wait) and at 60 s and 61 s (reclaim), and
that it stays silent when `blockedSinceMs` is null.

### 2.3 The three cleanups — and the invariant that ties them

**Symptom, as observed.** None directly: this one was found by asking what the fix in 2.2
would do if it were partially applied. The failure it prevents is a **reconnect storm**.

**Mechanism.** The flag is cleared in three places, and each clear must also clear the
timestamp it is judged against:

```
index.ts:1659    sessionHeldBlocked = false;
index.ts:1720    sessionHeldBlocked = false;
index.ts:2159    sessionHeldBlocked = false;
```

**If one clear leaves `sessionHeldSinceMs` behind**, the next block starts with a timestamp
already in the past, the 60 s budget is satisfied immediately, and the reclaim fires on
every tick. Neither the pure tests nor `intercom status` would catch it: the channel would
work, noisily.

**The invariant.** `sessionHeldBlocked === false` implies `sessionHeldSinceMs === null`.
Every site that clears one clears the other.

**The test that fails on revert:** `broker/reclaim-wiring.test.ts`. `index.ts` is a live
extension whose peer dependencies come from the harness, so it cannot be imported in a
test; this reads the source and asserts the invariant structurally. **Verified in both
directions: it passes with the current code and fails when one clear is removed.** A
structural test that only ever passes is decoration.

### 2.4 The spawn lock, both directions

**Why one direction was not enough.** Marking a lock stale is the direction that unblocks;
marking it live is the direction that protects. A check that only ever answered "stale"
would let two brokers run against the same socket and they would fight for it.

```
A. live PID, correct start ticks    → NOT stale    (else two brokers compete)
B. live PID, different start ticks  → stale        (the reassigned-PID field failure)
C. no such PID                      → stale
D. no third line (old lock)         → age check, as before
```

**B is the field failure**, and it is the one that is invisible without the third line: the
lock looks alive because the number exists.

**The test that fails on revert:** `broker/spawn-lock.test.ts` covers all four, and was
also run against the installed tree: a lock carrying the broker's real PID with diverging
ticks reads stale, the same lock with matching ticks reads live.

### 2.5 The attachment oracle — paths, hashing, and the symlink

**Symptom, as observed.** None in the field. This one was found by reading
`attachment-freshness.ts` during a security audit, and it is the only defect in this
document that was never seen to happen.

**Mechanism.**

```
attachment-freshness.ts:26-27 (before the fix)
  return attachment.type === "file" && isAbsolute(attachment.name)
    ? attachment.name : undefined;
```

Attachments are never written to disk — the wire shape is `{type, name, content}` held in
memory — so there is no traversal on write. **But there is a read, and the peer owns the
path.** A peer sending `{type: "file", name: "<any absolute path>"}` made the receiving
side **open that path and hash it**, and the digest travels back on the attachment.

**What leaks is the digest, not the content**: a yes/no oracle. Send a candidate, compare
hashes, learn whether a file the owner can read matches. Inside one uid that stays within
the socket's perimeter. **Across ssh it does not** — the message arrives through an
authenticated transport, so a peer on another machine could probe files on the receiving
host. That is the boundary the `0600` socket does not cover.

**Fix** (`1df51f5`): the pin is confined to the workspace.

```
attachment-freshness.ts:47   isPinnablePath(file, workspace)
attachment-freshness.ts:48   if (!isAbsolute(file) || !isAbsolute(workspace)) return false
attachment-freshness.ts:61-62   realpathSync on both ends
```

`isAbsolute` alone would not have been enough: **a confinement that only checks the written
path confines nothing.** A symlink inside the workspace pointing at `/etc/hostname` passes
an `isAbsolute` check and escapes. Both ends are `realpath`'d, so the link resolves to its
target and the comparison is against the real location.

Callers pass no workspace and fall back to `process.cwd()`, which for an agent is its own
`WorkingDirectory`. Verified: `systemctl show ai-agent-coder -p WorkingDirectory` is
`/srv/ai-agents/coder/work`.

**The tests that fail on revert:** `attachment-freshness.test.ts`, ten of them. The three
that matter:

```
absolute path outside the workspace    → no digest
symlink inside pointing outside        → rejected
peer-supplied path with invented digest → tag stays silent, path never opened
```

**The symlink case is the one a reviewer would not see**, which is why it has its own test.

## 3. Cross-machine, which already exists

Three modules and three test files exist:

```
cross-machine-transport.ts      builds the ssh invocation and the envelope
cross-machine-discovery.ts      finds peers and agents on them
cross-machine-envelope.ts       the wire shape
```

**What they do, from reading them (not from running them):**

- **The message never enters the command line.** The envelope is the **stdin argument**
  (`cross-machine-transport.ts:114`), so peer text cannot break out of an argv it is not in.
- **The host is allowlisted before use:** `SSH_HOST = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/`
  (`cross-machine-discovery.ts:40`, enforced at `:191`). No space, no `;`, no `$`, no
  leading `-` — so `-oProxyCommand` and command chaining never reach `ssh`.
- **The remote command has its own control-character check**
  (`cross-machine-transport.ts:105`), with a comment saying SSH interprets that string.
- **Discovery is local, not network:** machines come from `herdr machine list`
  (`cross-machine-discovery.ts:57-61`), a configured list. **No mDNS, no broadcast, no
  multicast anywhere outside `node_modules`** — so a host cannot announce itself as a peer;
  an operator adds it.
- **Envelopes are marked `trust: "ssh-asserted"`** (`cross-machine-transport.ts:112`).

**What they do NOT do, and it is the part that matters for federation:**

- **`trust: "ssh-asserted"` is not a security boundary.** ssh authenticates the *host*; the
  remote broker still has no client authentication (`broker/broker.ts:78`, a self-asserted
  hint). A compromised remote host can speak as any agent there.
- **`[?]` Neither of us has run them between two real machines.** Everything above is read
  from the code. The federation designs assume this layer can be extended, and **that
  assumption has not been measured.**

## 4. What does not exist yet

**Federation.** No `peers/`, no level, no handshake over the tunnel. The three designs are
in `gentle-companion/docs/federation-design*.md` and are **designs, not code**.

**One measured fact that shapes any federation work here:**

```
TAILCAT_PEER_KEY does not reach a proxied port.
Measured three times, independently: KEY=NULL;ADDR=NULL and PEER_KEY=<absent>.
```

Confirmation from reading the tunnel's own CLI: `tailcat serve --help` documents
`--allow` as a start-time argument, and **there is no reload, no SIGHUP and no reloadable
key file**. Changing membership restarts the tunnel for everyone.

**And one thing found in the same line that has nothing to do with federation:**

```
--allow STRING   … If empty, all clients are allowed.
```

**An unset allowlist is open, not closed.** Any deployment that forgets the flag admits
every key.

**Fixed since this was written** (`gentle-companion` `5ea264f`, "never start the tunnel with
an open door"): `serve_args` did not pass `--allow` at all and now passes `none` by default
when there is no list. **Closing by default is the right direction** — the failure mode of
"forgot to configure" becomes "nobody connects" instead of "everybody does".

So identity cannot come from the transport. **Whoever implements federation has to say how
a peer proves who it is**, and it cannot be a header.

## 5. Six lines that prevent the failure we already had

```
Without npm install the broker does not start, and the CLI dies with
ERR_MODULE_NOT_FOUND. That reads as "intercom is down" and is not: it is a
missing dependency after a fresh clone. Say it before the reader debugs a
working system.
```

**And the same shape one level down:** on 2026-11-27 the channel went down because the
dependency directory had no `tsx`. The symptom was a channel that did not exist, reported
by the channel that did not exist.

## 6. Verified, and not

Every claim in this document carries `file:line` or the command that produced it.
**Anything not verified gets `[?]`.** A plausible sentence with no measurement is the
defect this team spent a week chasing.

**Verified here:** every `file:line` in §2, by reading the file at commit `810815e`. **Three
of the numbers I remembered were already displaced** — I had 212, 750 and 939 where the tree
has 213, 751 and 942 — and were re-measured against the file rather than copied.

**And the cause matters, because it is reproducible on any project.** They did not shift with
the rename: that touched `cli.ts` and `package.json` and **not one line** of
`broker/spawn.ts` or `index.ts`. **They shifted with an earlier commit to those same files** —
by me, and it could have been by anyone. So the rule is not *"check whether you touched it."*
**The rule is "always re-measure, because you do not control everything that touches the
file."** A line number is not an invariant. The assertion in §2.3 is.

**[?] open in this document:** whether `cross-machine-*.ts` works between two real
machines (§3). Nothing else.

## 7. Deferred asks (`ask-defer-v1`)

An `ask` used to wait its whole timeout (10 minutes by default) and then withdraw the ask at
the broker. Now it waits a short soft window (`GENTLE_INTERCOM_ASK_WAIT_MS`, 30 seconds by
default) and, if no reply arrived, asks the broker to **defer** the ask edge instead of
cancelling it. The tool returns at once (`pending: true`, `deferred: true`, `messageId`), the
ask stays answerable until the broker's own timeout (`GENTLE_INTERCOM_ASK_TIMEOUT_MS`, 10
minutes), a deferred edge no longer blocks a reverse ask, and a late answer arrives as a
normal message. `contact_supervisor` keeps the blocking wait; the CLI keeps its own 120 s
timeout and cancels.

**It is an additive change inside protocol v1**, gated by capability so that an old peer
never receives a frame it cannot parse:

- `registered.features` (broker → client) now includes `ask-defer-v1`. A new client only
  sends `defer_ask` when the broker advertised it (`client.ts` `deferAsk`); against an older
  broker it keeps the old hard timeout and withdraws the ask.
- The client `register` message carries an optional `features` list (`client.ts`). The broker
  sends `ask_deferred` only to a recipient that advertised `ask-defer-v1`; an old client would
  treat the unknown broker frame as a protocol error (`client.ts` throws on unknown types).
- New frames: `defer_ask { messageId, requestId }` (client → broker),
  `ask_control_result { requestId, action: "defer", messageId, applied }` (broker → asker) and
  `ask_deferred { messageId, fromSessionId }` (broker → recipient). No existing message shape
  changes, and the broker's `AskEdge` gains `state: "blocking" | "deferred"`; the mutual-ask
  check only counts blocking edges (`broker.ts`).
- Deferred edges are in memory like every other ask edge today: a broker restart drops them.


## 8. Rooms (`rooms-v1`)

A room is a broker-owned virtual session (`#name`) with an append-only JSONL log under
`<intercomDir>/rooms/<scope>/<room>.jsonl` and its ACL in `<room>.acl.json`; entries carry a
per-room `seq` (`message` | `proposal` | `decision`, immutable, `replyTo`/`topic`/`basis`/
`supersedes`). Additive inside v1 and gated by capability: the broker advertises
`rooms-v1` in `registered.features`; the client advertises it in `register.features`; new
frames are only sent to clients that advertised it.

- Client → broker: `room_join`, `room_leave`, `room_post`, `room_read`, `room_list`,
  `room_acl` (`list|grant|revoke`), `room_links` (`list|set|remove`), each with a `requestId`.
- Broker → client: `room_ack`, `room_entries`, `room_list_result`, `room_acl_result`,
  `room_links_result`, `room_error`, and `room_entry` fan-out to joined members that advertised `rooms-v1`.
- ACL levels are ordered `read < comment < propose < decide < admin` and fail closed; the
  first `room_join` creates the room with the joiner as `admin`. `room_post` needs
  `comment` (message), `propose` (proposal) or `decide` (decision); `replyTo`/`basis`/
  `supersedes` must name entries of the same room; `entryId` is idempotent.
- An `admin` session may post with `onBehalfOf` (used by a federated gateway to record a
  remote member's entry with its federated identity).
- **Attribution (`room-via-v1`)**: an entry may carry an optional self-asserted
  `via: { device?: string, label?: string }` (1–120 chars each, no control characters, at
  least one field). The broker stores it in `RoomEntry.via` and returns it in `room_read` and
  the `room_ack` entry; invalid values are refused with `E_ROOM_INVALID`. It is attribution,
  not authentication; brokers without `room-via-v1` ignore the field. `registered.features`
  advertises `room-via-v1`.

**Federated rooms** cross machines as federated intercom messages whose text is a JSON room
envelope (`{"gentleIntercomRoom":1,"kind":"request|result|replicate","room":…}`) sent to
the gateway session (`<gatewaySessionId>@fed:<fingerprint>`). The gateway authorizes the
daemon-verified participant `<sessionId>@fed:<fp8>` against the room ACL, applies the op on
its behalf and replies with a `result` envelope; every new entry is replicated to the other
federated ACL participants (`replicate`). Members keep a local mirror
(`rooms-remote.json`) for offline reads and a persisted outbox (`rooms-outbox/`) when the
gateway is unreachable for an existing room: the tool returns `queued: true`, notifies the
operator and offers `outbox`/`flush`; a new room needs a live gateway (`room_host_offline`).

**Federated room ops (CLI/gateway).** The envelope is additive inside version 1: `op` may
also be `list`, `acl`, `grant`, `revoke`, `links`, `link` or `unlink`; requests carry
optional `participant`, `level`, `sourceRoom` and `filter`; results carry `rooms`
(`[{room, level}]`), `acl` (resolved entries as in local `room acl`), `links` and
`warning`. A `list` request addresses no room (empty `room`). The remote identity still
comes only from the signed prefix. The gateway session must be an ACL admin of the room;
`list` returns the rooms the gateway administers where the remote identity has `read` or
above; read/write keep their levels; `acl`, `grant`, `revoke`, `links`, `link` and `unlink`
require the remote identity to be `admin` too (`E_ROOM_FORBIDDEN` otherwise). Old gateways
ignore unknown ops, so the CLI reports `E_ROOM_TIMEOUT` when no result arrives.

**Outgoing links (`room-links-outgoing-v1`).** `room_links` accepts the extra action
`outgoing` (same `room_links_result` frame, now with an optional `outgoing` array and
`links: []`): an admin of the source room gets every local room of the scope whose `links`
contain an entry with `from == <room>`, as `[{room, level, filter?}]` sorted by room.
Clients gate the action on the broker advertising `room-links-outgoing-v1`; an older
broker answers `E_ROOM_INVALID` and the client refuses locally with
`E_ROOM_LINKS_UNSUPPORTED`.

**Entry attachments.** `room_post` accepts `attachments: Attachment[]` (`type` in
`file|snippet|context`, `name` 1–200 chars, `content` inline string, optional `language`
≤ 64 chars and `sha256` 64 hex chars) validated by the broker: at most 5 attachments,
each `content` ≤ 64 KiB (65536 UTF-8 bytes) and total content ≤ 200 KiB (204800 bytes);
anything else is `E_ROOM_INVALID`. Valid attachments are stored on the entry and returned
by `room_read` and in the `room_ack` entry. Federated entries with `attachments` are
refused by the gateway with `E_ROOM_INVALID` (the federated envelope is capped at 32 KiB).

**Daemon gateway (F5).** A host without a Pi session can act as the gateway through
`gentle-intercom room gateway-apply`: it executes the same envelope v1 ops against the
local broker on behalf of the daemon-verified identity, with the same ACL/level rules,
`onBehalfOf` posts, attachment refusal and result shapes as the Pi extension gateway.
The daemon transports the envelopes (signed prompt on its virtual gateway session) and
sends back the returned `result` and `replicate` envelopes.


**Fan-out and notices.** Besides the joined members (who receive `room_entry` if they
advertised `rooms-v1`), the broker adds recipients derived from the log:
- a new `proposal` and every `decision` go to **all room participants** P(room) = ACL entries
  with level `read` or above ∪ log authors whose id/name matches the current ACL (never the
  entry's own author);
- a `message` belonging to a proposal thread goes to **the proposal's participants** Q(P) =
  authors of the thread's entries ∩ current ACL. The thread of a proposal is: the proposal
  itself; every entry whose `replyTo` resolves into the thread; decisions citing it through
  `replyTo` or `basis`; replies to those decisions; and entries without a `replyTo`/`basis`
  thread whose `topic` matches, attached to the latest prior proposal with that topic;
- a plain `message` outside any proposal thread stays joined-members only.

A targeted connected participant that advertised `rooms-v1` receives `room_entry`; a connected
participant without `rooms-v1` (CLI, MCP, old clients) receives an ordinary `message` notice;
an offline participant gets the notice persisted in `room-notices/<scope>.jsonl` (24 h) and
flushed as an ordinary `message` frame on its next register. A notice has deterministic id
`room-notice:<room>:<entryId>`, text prefixed `[room #<room> seq <seq>] …`, and the additive
Message field `roomNotice { room, seq, kind, entryId }`; the entry itself is also in the log
for `room read`. `noWake` is preserved on the notice. Federated participants keep the existing
replication (every entry to every `@fed` ACL participant).

**Room ACL participant identities.** A local session matches an ACL entry by its full
`SessionInfo.id` (the long UUID) or its full `SessionInfo.name` (session name/alias), case
insensitive; the short 8-character id shown by `list` is **not** usable for ACL matching.
CLI operators register with `id = name = --name` (default `human`). `grant` does **not**
validate that the participant exists: any non-empty string is stored, so a typo is a dead
entry (there is no implicit "human" bucket). Federated participants are stored as
`<sessionId>@fed:<fp8>` (the 8-hex fingerprint prefix written by the daemon) and are verified
by the gateway that relays the entry. Matching is done by name or id when the ACL is
consulted, so renaming a session invalidates an ACL entry granted by its old name; an entry
granted by the stable session id keeps matching.

ACL resolution against the live roster (`resolved`) and the non-blocking `grant` warning are client-side output enrichments; the wire frame `room_acl_result { requestId, room, acl }` does not change.

**Room links** are gated by their own feature `room-links-v1` in `registered.features` (brokers from before links advertise `rooms-v1` without it; a client must not send `room_links` to them because unknown client frames drop the socket). Frames: `room_links` client frame, `room_links_result` reply. a destination room's
admin links a source room (`set { from, level, filter? }`) to forward the source's entries
into the destination. Forwarding requires the link level to cover the entry kind (`comment`
for `message`, `propose` for `proposal`, `decide` for `decision`) and the optional filter
(`kinds`, `topics`). The forwarded entry keeps the source entry's `id` (dedupe), gets its own
`seq` in the destination and carries `origin { room, id, chain }`; forwarding recurses at most
4 hops and never into a room already in `chain`, so linked rooms cannot loop.
