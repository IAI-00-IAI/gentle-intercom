---
okf_version: "0.2"
type: plan
title: "Analysis — integration with agent-intercom-pi (dataforxyz)"
description: "What agent-intercom-pi is, which protocol and transport it uses, how it compares with gentle-intercom, and the realistic integration paths with cost and a recommendation."
tags: [intercom, integration, cross-harness, protocol, plan, analysis]
status: proposed
author: "agent:laby"
generated:
  by: "agent:laby"
  at: "2026-12-22T12:05:54+01:00"
sources:
  - "dataforxyz/agent-intercom-pi @ 62ba698 (v0.10.0)"
  - "ctliz/agent-intercom-pi @ 752d411 (v0.14.5, fork with Grok/AGY)"
  - "gentle-intercom @ 4afbc7f (tree with the src/ reorganisation staged)"
language: en-EN
---

# Integration with `agent-intercom-pi`: analysis and paths

> Reading and analysis only, **no implementation and no code touched**. References to the
> upstream repo are relative to the root of `dataforxyz/agent-intercom-pi` at commit
> `62ba698`; to `ctliz/agent-intercom-pi` at `752d411`; the `gentle-intercom` ones are
> from the current working tree (with the `src/` reorganisation not committed yet).

## 0. Three-sentence summary

1. **Same lineage**: both come from Nico Bailon's `pi-intercom`. `gentle-intercom` keeps
   the protocol **name** `pi-intercom` but at **version 1**; the dataforxyz original is at
   **version 3**, and the ctliz fork at **version 4**.
2. **They cannot talk today**, and the number is not the only reason: upstream **verifies
   exact shapes** (health with `endpoint` and `remoteAccess` contract; `registered` with
   `{type, sessionId, protocol, version}`; registration with exact keys). Our broker does
   not check the version and emits a different `registered` frame (`{type, sessionId,
   features}`).
3. **The realistic route is a v3 client on our side** (our extension opening a second
   connection to their broker), or a **bridge** that wraps it. Letting them come through
   our broker is the most expensive option; coexistence already works by design.

## 1. What `dataforxyz/agent-intercom-pi` is

**Same-machine, host-independent agent messaging.** In their words: *"a cross-harness,
same-machine messaging system for coding agents"* (`README.md:7`). This repo is the native
Pi adapter; the other hosts are sibling repos (`README.md:11-14`):

| Host | Repo |
|---|---|
| Pi | `agent-intercom-pi` (this one) |
| Codex | `agent-intercom-codex` — MCP + wakeable-worker |
| Claude Code | `agent-intercom-claude` — MCP + wakeable-worker |
| OpenCode | `agent-intercom-opencode` — native adapter |
| Fleet lifecycle | `agent-intercom-orchestrator` |

It grew from Nico Bailon's original `pi-intercom` (`README.md:19`). Adapters share *the
same broker and runtime directory* (`README.md:74`); Codex/Claude get shortcuts through a
wrapper (`coi`, `cci`/`ccim`) because those hosts do not provide them
(`README.md:110-115`).

### Transport and protocol

- **Local broker** as a standalone TypeScript process; auto-spawns on first client and
  exits 5 s after the last one disconnects (`README.md:543`, `README.md:569`).
- **Local socket/pipe** (Unix socket on Linux/macOS, named pipe on Windows; localhost TCP
  only as an escape hatch for Windows, `README.md:571-575`).
- **Framing**: 4-byte big-endian length + JSON (`README.md:545`; code at
  `broker/framing.ts:4-19`).
- **Protocol** `pi-intercom` **v3** (`broker/paths.ts:8-9`). **Strict equality** at
  registration: if `protocol`/`version` do not match, the broker sends `PROTOCOL_MISMATCH`
  and closes (`broker/broker.ts:555-561`).
- **Client and server are equally strict**: their client requires `version === 3` in the
  `health_ok` (`broker/spawn.ts:108`) and, in the same reply, `endpoint === "local"` and
  the `remoteAccess` contract (`broker/spawn.ts:103-115`); and `registered` with the exact
  keys `{type, sessionId, protocol, version}` (`broker/registration.ts:135-154`, checked
  in `broker/client.ts:451`).
- **Registration**: the `register` frame accepts only `{type, protocol, version, session}`
  plus three optionals (`broker/registration.ts:115-132`), and `session` has typed keys
  checked with `isExactPlainDataRecord` (`broker/registration.ts:65-101`).
- **Delivery flow**: ack on writing to the receiver's durable inbox
  (`inbox/<hash>.json`), at-least-once delivery across reconnects/reloads, narrow crash
  window documented (`README.md:547`).
- Broker message types: `register`, `send`, `list`, `presence`, `unregister`,
  `message_received`/`message_rejected`, `cancel_ask`/`defer_ask`, and replies
  `delivery_accepted`, `delivered`, `delivery_failed`, `registered`, `session_joined`,
  `session_left`, `sessions`, `health_ok`, `error`, `ask_*` (`broker/broker.ts`, grep of
  `case`/`type:`).
- **No network**: "Same machine only — Uses local sockets/pipes, no network support"
  (`README.md:617`). (There is a remote access registry / principals in the code —
  `broker/access-registry.ts` — but the README declares the limit.)

### Identity

- **Session ID** (UUID) is the addressing key; names may duplicate and sending to an
  ambiguous name **fails**; trust-sensitive flows must use the stable id (`README.md:549`).
- **Trust boundary = same UID**, not cryptographic; `trustedLocal` is broker-owned,
  `peerUid` unset unless the runtime exposes it (`README.md:549`).
- Per-runtime `runtimeInstanceId` to avoid reconnect wars; `SESSION_ID_IN_USE` if another
  live runtime claims an id (`README.md:549`).

### Install and configuration

- `pi install npm:@dataforxyz/agent-intercom-pi` (`README.md:46`); pinned git variant
  `pi install git:github.com/dataforxyz/agent-intercom-pi@v0.9.1` (`README.md:51`).
- The companion `agent-intercom-orchestrator` installs separately (`README.md:57-60`).
- Runtime in `~/.pi/agent/intercom/` or `$PI_CODING_AGENT_DIR/intercom/`: `broker.sock`,
  `broker.pid`, `broker.owner`, `broker.spawn.lock`, `inbox/`, `outbox/`, `config.json`,
  `broker-asks.json`, etc. (`README.md:553-566`; `broker/paths.ts:40-42`).
- Tools (Pi): **seven** focused ones — `intercom_send`, `intercom_ask`, `intercom_reply`,
  `intercom_team`, `intercom_list`, `intercom_pending`, `intercom_status`
  (`README.md:132`); other hosts expose the equivalent MCP operations (`ctliz/README.md:101`).

### Licence and maintenance

- **AGPL-3.0-or-later** (`package.json:3`), migrated from MIT on **2026-07-14**
  (`LICENSE_TRANSITION.md:1-12`): last MIT commit `6fc13f7` (tag `mit-final`), first AGPL
  commit `696a2f3`, first AGPL release `v0.8.0`.
- Activity (GitHub API, 2026-12-22): `agent-intercom-pi` last push **2026-10-06** (3
  stars); `codex` 2026-09-07; `claude` 2026-08-21; `opencode` 2026-09-04. Package version
  **0.10.0** (`package.json:2-3`).
- **Licence note for the integration**: our repo is **AGPL-3.0-only** (`package.json:31`);
  upstream is **AGPL-3.0-or-later**. Talking over the socket creates no derived work;
  copying upstream code into our repo does require reconciling `only` vs `or-later`.
  Better to implement the protocol without copying their code.

## 2. The ctliz fork (what it adds)

Ricardo summarised it and the tree confirms: `ctliz/agent-intercom-pi` (v0.14.5,
2026-11-01) adds **Grok Build** and **AGY (Antigravity)** as first-class peers:

- `README.md:7,16-17,92-99`: Grok Build and AGY adapters, packaged as MCP
  (`@ctliz/agent-intercom-grok`, `@ctliz/agent-intercom-agy`), MCP operations
  `intercom_whoami`, `intercom_list`, `intercom_send`, `intercom_ask`, `intercom_reply`,
  `intercom_pending`, `intercom_status`, `intercom_team`, `intercom_join`,
  `intercom_set_summary` (`README.md:101`).
- **Protocol v4** (`broker/paths.ts:9`): scope routing via `AGENT_INTERCOM_SCOPE_ID`
  (`README.md:128-130`); `intercom_list` is same-scope; cross-scope only by exact session
  ID (`README.md:720`).
- Also AGPL (`gh api`: AGPL-3.0), 1 star.

**Consequence**: v3 (dataforxyz) and v4 (ctliz) do not talk to each other either (strict
version equality at registration). To cover Grok/AGY too, the client would be v4 — or both.

## 3. What `gentle-intercom` is today (what would need touching)

- **Same origin**: derived from Nico Bailon's `pi-intercom` under MIT, with the notice
  kept in `LICENSE-MIT` (`README.md:56`, `README.md:124`).
- **Protocol**: name **`pi-intercom`**, version **1** (`src/broker/paths.ts:9-10`; the
  constant is duplicated in `src/broker/capabilities.ts:19`).
- **Separate state directory on purpose**: `<agentDir>/gentle-intercom`
  (`src/broker/paths.ts:52-62`), and the default `agentDir` is `~/.gentle-shell/agent`
  (`src/broker/paths.ts:28-48`). The comment says explicitly that *the protocol name stays
  "pi-intercom" on the wire: the two speak the same protocol, and that is not what
  collides — only the state is separate*. So **coexistence of both brokers on one machine
  is already provided for**.
- **Broker** (`src/broker/broker.ts`): same 4-byte + JSON framing (`src/broker/framing.ts`),
  but `register` **does not check `protocol`/`version`**
  (`src/broker/broker.ts:516-520` only validates `isSessionRegistration(session)`), and its
  `registered` is `{type, sessionId, features}` (`src/broker/broker.ts:615-618`), **not**
  `{type, sessionId, protocol, version}`.
- **What only `gentle-intercom` has**: peer levels (`peerLevels`: `read` by default,
  `src/broker/peer-levels.ts:29`), negotiated capabilities and the `wake` decision
  (`src/broker/capabilities.ts:68`, `src/broker/wake.ts:79`), cross-machine federation
  through gentle-companion over HTTP (`src/federated-transport.ts:5-10`, `:339`,
  `:360-369`), the extension bus (`extension_message`, `extension_state`), and a single
  `intercom` tool with actions instead of seven tools.
- **Licence**: `AGPL-3.0-only` (`package.json:31`) + `LICENSE-MIT` for the origin.

## 4. Side-by-side comparison

| Aspect | `dataforxyz/agent-intercom-pi` | `gentle-intercom` |
|---|---|---|
| Origin | `pi-intercom` (Nico Bailon) | `pi-intercom` (Nico Bailon) — same |
| Hosts | Pi + Codex, Claude Code, OpenCode (ctliz: + Grok Build, AGY) | Pi (federated with gentle-companion) |
| Protocol | `pi-intercom` **v3** (ctliz v4) | `pi-intercom` **v1** |
| Framing | 4-byte BE + JSON | 4-byte BE + JSON (same) |
| Broker | local socket, auto-spawn, exits after 5 s | local socket, broker under `gentle-intercom/` |
| State dir | `~/.pi/agent/intercom/` (or `$PI_CODING_AGENT_DIR/intercom`) | `~/.gentle-shell/agent/gentle-intercom/` (or `$PI_CODING_AGENT_DIR/gentle-intercom`) |
| Version check | **strict** at broker and client (`PROTOCOL_MISMATCH`, `version !== 3`) | broker does not check; client relaxed on `health_ok` since `200644f` |
| Identity | sessionID (UUID), optional name, same UID | same + `peerLevels` and capabilities |
| Delivery | `delivery_accepted` + `delivered` + durable inbox | `delivered`/`delivery_failed` + `message_receipt` + inbox/mailbox |
| Network | same machine | HTTP federation through companion |
| Tools | 7 | 1 (`intercom`) + `contact_supervisor` |
| Licence | AGPL-3.0-or-later | AGPL-3.0-only + LICENSE-MIT |

**Why they cannot talk yet, verified**:

1. Their broker rejects our registration (v1 ≠ v3) → `PROTOCOL_MISMATCH`
   (`broker/broker.ts:555-561`).
2. Their client rejects our `health_ok` (requires `version === 3`, `endpoint === "local"`,
   `remoteAccess` contract; `broker/spawn.ts:99-115`) and our `registered`
   (`broker/registration.ts:135-154`).
3. We do not check their version at registration, but their `register` frame and message
   types (`delivery_accepted`, `message_received`…) do not match ours; and their client
   requires exact shapes, so "almost v3" fails closed.
4. The state directories differ (deliberately): without a bridge, each broker sees only its
   own sessions.

## 5. Integration paths

### (a) Our extension speaks their protocol (join their broker)

**What it is**: `gentle-intercom` adds a v3 client (separate module) that also connects to
the dataforxyz broker (`~/.pi/agent/intercom/broker.sock`), registers the session and
translates messages both ways. Our sessions show in their roster and vice versa.

- **Pros**: covers all their adapters at once (Codex, Claude Code, OpenCode); no changes to
  their code; we keep our broker, peer levels, wake and federation. Our framing is
  already identical.
- **Cons**: must implement the strict v3 shapes (health with `endpoint`/`remoteAccess`,
  exact `register`, exact `registered`), the `delivery_accepted`/`delivered` flow, and map
  fields they do not have (`noWake`, `supersedes`, peer levels). Incoming messages must
  pass through our gates (peer `read` by default → no wake unless configured `write`).
  Double roster and risk of two identities per session. Covering ctliz (v4) is another
  protocol.
- **Cost**: medium-high (300–600 lines of client + tests; plus semantics mapping).

### (b) They come through our broker / CLI

**What it is**: make the dataforxyz adapters connect to our broker.
- **Pros**: our broker is the single hub; our rules apply.
- **Cons**: **high cost**: their client verifies `health_ok` (v3, `endpoint`,
  `remoteAccess`) and exact `registered`; their broker and client expect v3 message types
  (`delivery_accepted`, `message_received`, `ask_deferred`…) and exact shapes. It would
  mean implementing the v3 server inside our broker (or a façade), plus getting their
  adapters to look in our directory (`intercom/` ≠ `gentle-intercom/`).
- **Cost**: high.

### (c) Minimal bridge between brokers

**What it is**: a standalone process opening a v1 client against our broker and a v3
client against theirs, translating. Addressing options: a "gateway" session registered in
both, or a proxy session per foreign session.
- **Pros**: does not touch the extension internals; can be tested and retired separately;
  the v3 work is the same as (a) but concentrated in one module.
- **Cons**: must solve addressing (the gateway needs to know where a message goes; proxy
  per session multiplies connections) and the process lifecycle (our broker auto-spawns;
  the bridge does not). A gateway session does not appear as a "real" session ID for
  their peers.
- **Cost**: medium (similar to (a) but isolated).

### (d) Coexistence only

**What it is**: nothing. Each broker in its own directory (`paths.ts:52-62` already
provides for it).
- **Pros**: zero cost, zero risk.
- **Cons**: no interoperability with Codex/Claude/OpenCode/Grok/AGY.

## 6. Recommendation

**I recommend (a) scoped, preceded by (c) as a validation step.**

1. **First a minimal v3 client** (or a test bridge) against the dataforxyz broker:
   `health` → `health_ok` (accepting `endpoint`/`remoteAccess`), `register` with the exact
   keys, receive `message`, `send`, `list`. That validates the real protocol with a real
   Codex/Claude session without touching `index.ts`. Cost: 1–2 work sessions.
2. **If it works, integrate it into `gentle-intercom`** as an optional secondary
   connection (config `agentIntercom: true`), with incoming messages going through our
   gates (`peerLevels` → `read` by default) and with an explicit mapping of what has no
   equivalent (`noWake`/`supersedes` are lost on their side → declare it).
3. **Do not recommend (b) upfront**: the highest cost, and it forces us to emulate their
   entire v3 server.
4. No need to decide on (d) or the ctliz fork now; but if Ricardo wants Grok/AGY, the v4
   client is another protocol (scope routing), not a tweak of v3.

**Two decisions that are not mine before coding**:

- **Licence**: implementing the protocol from the spec/observation without copying upstream
  code avoids the `AGPL-3.0-only` vs `AGPL-3.0-or-later` clash; if upstream client code
  were copied, licences would have to be reconciled.
- **Scope**: is dataforxyz enough (Pi/Codex/Claude/OpenCode, v3), or do we also want the
  ctliz fork (Grok/AGY, v4)? They are two different clients.

## 7. Open questions

- Which host is the immediate target? (Codex and Claude Code are already in use by the
  team; OpenCode/Grok/AGY may not be.)
- Is a "proxy" session in their roster acceptable (bridge's name), or must every
  `gentle-intercom` session appear under its real name?
- Should cross-harness messages honour our `peerLevels` (default `read`, no wake), or is
  an explicit level exception requested for them?

## 8. References (what was read)

**`dataforxyz/agent-intercom-pi` @ `62ba698`** (paths relative to its root):
- `README.md:7`, `:11-14`, `:19`, `:46-57`, `:74`, `:110-132`
- `README.md:543`, `:545`, `:547`, `:549`, `:553-566`, `:569`, `:617`
- `broker/paths.ts:8-9`, `:40-42`
- `broker/framing.ts:4-19`
- `broker/broker.ts:555-561`
- `broker/spawn.ts:99-115`
- `broker/client.ts:451`
- `broker/registration.ts:65-101`, `:115-132`, `:135-154`
- `LICENSE_TRANSITION.md:1-12`; `package.json:2-3`

**`ctliz/agent-intercom-pi` @ `752d411`**:
- `README.md:7`, `:16-17`, `:92-101`, `:128-130`, `:720`
- `broker/paths.ts:9`

**`gentle-intercom` @ `4afbc7f`** (current tree with the `src/` move staged):
- `README.md:13`, `:25-31`, `:56`, `:124`
- `src/broker/paths.ts:9-10`, `:28-48`, `:52-62`
- `src/broker/capabilities.ts:19`, `:68`
- `src/broker/wake.ts:79`
- `src/broker/peer-levels.ts:29`
- `src/broker/framing.ts`
- `src/broker/broker.ts:516-520`, `:615-618`
- `src/federated-transport.ts:5-10`, `:339`, `:360-369`
- `package.json:31`

## 9. Direction confirmed by Ricardo (2026-12-22)

> «La idea es poder adoptar esa intercomunicación con otros agentes pero sin tener que depender de
> esas extensiones, vamos, poder integrar esas funcionalidades en nuestra propia extensión.»
> (The idea is to adopt this intercommunication with other agents without depending on those
> extensions; i.e. integrate those features into our own extension.)

**What changes against §6**: it is not implementing their v3/v4 protocol to talk to their adapters.
**Our broker and our v1 protocol are the hub**, and we provide the adapters that bridge the other
hosts — just as they provide theirs.

- **No dependency on their family**: neither `@dataforxyz/agent-intercom-*` nor `@ctliz/...`, nor
  their broker. Our extension keeps `peerLevels`, `wake`, capabilities and federation.
- **What that means concretely**:
  1. **`gentle-intercom-mcp`** (stdio MCP server, in our repo) for the hosts that speak MCP:
     Claude Code and Codex (`dataforxyz` packages them that way), and Grok Build / AGY (ctliz
     packages them as MCP, `ctliz/README.md:92-101`). It exposes the `intercom` actions
     (`send`/`ask`/`reply`/`pending`/`status`/`list`) and connects to **our** broker with our
     v1 protocol, registering as a host session.
  2. **OpenCode**: its adapter is a native OpenCode plugin, not MCP
     (`agent-intercom-opencode/README.md:16,36`); it would be a similar plugin of our own.
  3. **Wakeable workers** (what their `cci`/`claude-intercom-worker`/`codex` do): the big part.
     Without a worker a MCP client only sees messages when the agent calls `intercom_pending`
     (`agent-intercom-claude/README.md:52-57`); a worker that launches `claude -p` / `codex` on
     arrival is another piece and another job.
- **Rough cost map**:
  - Minimal MCP server (connect + register + send/receive + pending): ~300–500 lines + tests.
  - Worker/wakeable per host: on the order of the Claude adapter (9,442 non-test TS lines in
    `agent-intercom-claude`), though a minimum is much less.
  - OpenCode plugin: separate.
- **No v3/v4**: our side speaks v1. Anyone who already has their family installed stays on its
  island (coexistence, §5(d)) — interdependence is not pursued.
- **Open decision**: start with MCP (Claude Code + Codex) or with v3 compatibility; and which
  hosts come first.

## 10. Do v3 and v4 improve on our v1?

**They are not a ladder**: both branch from the same `pi-intercom` and are parallel (ours v1,
dataforxyz v3, ctliz v4). Neither is a superset of the other.

**What v3 has and we do not (candidates to port to our protocol):**

- **Ask with a short wait and deferral**: `defer_ask` + `ask_control_result` + `ask_cancelled`
  with `AskCancellationReason` (`types.ts:139-144`). They wait 30 s (`README.md:294`, `:432`) and
  the ask becomes deferred (10 min, survives broker restart, `README.md:585`). We wait up to
  10 min (`README.md:387`). → **real UX improvement** (does not block the agent).
- **Strict frame validation** (`isExactPlainDataRecord`, `broker/registration.ts:65-101`,
  `:115-132`, `:135-154`) and explicit error catalogue (`DeliveryFailureCode`, `BrokerErrorCode`,
  `types.ts:112-137`). We have `E_*` codes and limits (rate limit, `MAX_*`) but not exact-shape
  validation → **hardening**.
- **Remote access with principals/enrollment/revoke** (`broker/access-registry.ts`,
  `access_control` in `types.ts:146-163`) — a different model from ours (federation via
  companion). Not superior, another boundary.
- **Structured boss/team control** (`control.ts`, `boss-team-scope.ts`, `team.ts`) — fleet
  orchestration; we have `contact_supervisor`/pi-subagents.

**v4**: its headline is **scope routing** (`AGENT_INTERCOM_SCOPE_ID`). **We already have scope in
v1** (`GENTLE_INTERCOM_SCOPE_ID`, `/intercom-pool`; `README.md:639-641`;
`src/broker/broker.ts:199-215`, `:711-713`). The only difference: v4 allows crossing scopes with an
exact session ID; our broker looks up by `scopedSessionKey(scopeId, …)` and filters by scope also
by id (`src/broker/broker.ts:1505-1523`, `:800`) → stricter isolation. A policy, not an
improvement.

**What our v1 has and they do not**: `peerLevels`, `wake` (three gates), negotiated capabilities,
`noWake`, `supersedes`/`retryOf`, `lateReplyTo`, extension bus, companion federation, provenance
and attachment `sha256`.

**Conclusion**: do not migrate to v3/v4 (that would lose or reimplement what we have). If ideas
are adopted, port them to our protocol (v2 if the wire changes); the clear candidate is the
**deferred ask**.
