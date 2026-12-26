---
okf_version: "0.2"
type: spec
title: "Capability negotiation and the wake decision"
description: "How two nodes of different vintages agree on what they may do, and who decides whether an arriving message may interrupt. The contract as built and measured."
tags: [protocol, negotiation, wake, federation]
status: current
author: "process:sofy-session-01a2117c"
generated:
  by: "process:sofy-session-01a2117c"
  at: "2026-12-20T11:19:07+01:00"
sources:
  - id: gentle-intercom-f6da68a
    resource: "gentle-intercom @ f6da68a"
    title: "The tree this contract was read and measured on"
supersedes: "the provisional text by ORQ at b603662, kept verbatim in docs/negotiation-and-wake.reference-orq.md"
---

# Capability negotiation and the wake decision

Two requirements, and they are one change: a message may *not* interrupt, and two
nodes of different vintages have to agree on whether that is possible before anyone
relies on it.

This replaces ORQ's provisional text (`b603662`, kept verbatim in
[`negotiation-and-wake.reference-orq.md`](negotiation-and-wake.reference-orq.md)). The
specs below are the contract as it stands in code and tests at `f6da68a`; where the
provisional text described "today" before the change landed, this document says what
is true now, with the lines that make it true.

## The state at f6da68a

**Version and capabilities on the wire.**

```ts
broker/broker.ts:35        SELF_CAPABILITIES = ["wake", "attachments"]
broker/broker.ts:498-502   health_ok: protocol, version, capabilities
broker/capabilities.ts:54  readCapabilities(raw): unknown -> Capability[] | undefined
broker/capabilities.ts:68  negotiate(capability, ours, theirs): { available, reason? }
```

**Retired (2026-12-25, after `92748ce`):** `broker/capabilities.ts` and the dead
`peerCapabilitiesFor` / `peerCapabilities` map in `spawn.ts` were removed. `negotiate()`
and `readCapabilities()` had no consumer — the live negotiation is the broker's `features`
list with `supportsFeature()` (`src/types.ts`, `src/broker/client.ts:140`), which already
gates rooms, ask-defer, room-via, outgoing links and the extension bus. The wire
`capabilities` field in `health_ok` stays; its reader was the retired one. Removing the
module also removed the duplicated `INTERCOM_PROTOCOL_VERSION`.

`isBrokerHealthOkMessage` (`broker/spawn.ts:83-92`) checks `protocol` and
`typeof response.version === "number"` - no longer equality, since `200644f`. A future
numeric version can say hello; what the pair may do is negotiated separately.
(`spawn.ts` used to remember the peer's list for `peerCapabilitiesFor`; both were removed with `capabilities.ts`.)

**The wake decision** lives in `broker/wake.ts`. `decideWake` (`:79`) takes the
receiver's knowledge and answers one question: may this message interrupt?

| gate | owner | protects | denial |
| --- | --- | --- | --- |
| origin | the sender, about itself | its own agent waking others unasked | `wakeRequested: false` (the sender set `noWake`) |
| destination | the receiver, by the peer's level | a peer with `read` interrupting a running turn | applies only while a turn is running (`sessionIsIdle: false`); the floor is `write` |
| session | the receiver, by session | a session that does not accept being cut | `sessionAcceptsInterrupt: false` |

`wake = origin && destination && session`. The first denial decides and is named. The
level comes from this node's `peerLevels` config via `levelFor`
(`broker/peer-levels.ts:66`); **an unlisted peer is `read`** (`:29`), which protects a
running turn and says nothing about waking an idle session - there is no turn to cut.

**Wiring** - `index.ts:1651-1667` builds the input; `:1673-1677` emits the queued
receipt naming the gate; `:1709-1711` picks the delivery option:

```ts
startTurn ? { triggerTurn: true }
  : trigger ? undefined
  : wakeDecision.wake ? { deliverAs: "steer" } : { triggerTurn: false }
```

**A denial never interrupts.** `steer` is only for the permitted case (busy and
`wake === true`). On a denial, `triggerTurn: false` makes Pi defer the custom message
to the end of the running turn (`_pendingCustomMessages` in `agent-session.js`) or
append it immediately when idle: recorded and shown, never cutting in. A denied
message is still **delivered** - delivery never depends on a capability or a gate.

**The legacy branch** (`Pi < 1.2.0`, `pi#5581`): `index.ts:1719` wakes an idle session
with `pi.sendUserMessage(...)` because that older Pi cannot use `triggerTurn`. That is
only the *mechanism*; whether to wake at all is the same `wantsWake` decision
(`wakeDecision.wake && shouldTriggerInboundMessage`), applied there since `f6da68a`.
Before `2930435`, `triggerContext` existed only when `trigger` was true, so the gate
held by accident.

**The local subagent relay is not a peer.** `deliverLocalSubagentRelayMessage`
(`index.ts:2494`) delivers directly inside this process (`localRelay: true`, `:2514`);
`index.ts:1657` gives it `write` instead of consulting `peerLevels`. The peer table is
for peers, not for internal names a user would have to list.

## Specs

**N1. Negotiation, not equality.** A node announces what it can do; the pair uses
what both can. The reader accepts any numeric `version` (`broker/spawn.ts:91`).

**N2. An absent `capabilities` means "version 1, no capabilities".** Not "unknown, try
anyway". `readCapabilities` returns `undefined` for an absent field and also for a
list that contains non-strings (`broker/capabilities.ts:54-62`); an unusable list is
not a list.

**N3. The protocol version stays 1.** `broker/capabilities.ts:19` and
`broker/paths.ts:10`, pinned by `capabilities.test.ts:38` and `negotiation.test.ts:139`.
What N3 protects is that **we announce 1**, so a node predating capabilities still
talks to us; it does not mean refusing a future peer's numeric version - the reader
accepts it by design. *Resolved: the duplicate `capabilities.ts` constant was removed with the module; `paths.ts:10` is the single source.*

**N4. A capability is used only when both sides announce it.** The live form is the
broker's `features` list (announced at register, `src/broker/broker.ts:731`) and the
client's `supportsFeature()` (`src/broker/client.ts:140`), which gates rooms, ask-defer,
room-via, outgoing links and the extension bus. The separate `negotiate()` path was
retired as dead code (2026-12-25); the wake decision never consulted capabilities — it
uses `peerLevels`.

**W1. Three gates, ANDed, each denying by default.** The table above.
`wake = origin && destination && session`. The first denial decides, and it is named.

**W2. The origin gate is a claim, not a proof.** The receiver cannot verify the
sender's policy; `wakeRequested` comes from the message's `noWake`. A compromised peer
setting it true only reaches the two gates the receiver owns.

**W3. A message that is not injected is still recorded and still shown** - sender,
session, timestamp, id, and the gate that refused it travel with it. Since `f6da68a` a
denial never sets `deliverAs: "steer"`; the message waits for the end of the turn or
is stored idle.

**W4. Every denial names its gate and carries a remedy somebody can act on.**
`broker/wake.ts:79-107` (each gate's `because`), `index.ts:1673-1677` (the receipt),
and the level refusal names the level and the floor.

## What each side must do

**Sender:** announce capabilities; set `wake_requested` (`noWake`) only when its own
policy allows; keep the message in the envelope whether or not it may interrupt.

**Receiver:** compute the three gates with the level from its own table (unlisted =
`read`); treat the local subagent relay as internal (`write`), never as a peer;
deliver always; inject only when all three gates pass *and* the session is idle or the
wake is permitted; record and show otherwise; report the gate and its reason.

**Both:** with a peer that announces nothing there is no `wake` - the interface says
why, in the words of N4.

## Tests that pin this

- `broker/spawn.test.ts` - the wire acceptance: a `health_ok` with no `capabilities`
  field is still a peer, a newer numeric version is not refused by equality, and the
  protocol marker and request id are still required. (The retired `negotiation.test.ts`
  and `capabilities.test.ts` are gone with `capabilities.ts`.)
- `broker/wake.test.ts` - the three gates, their order, their naming.
- `intercom.integration.test.ts` - `a busy interactive session refuses an ask at the
  source and takes a plain message` (E_TARGET_BUSY, 2026-12-11), plus the
  steered/noWake/destination-gate cases. A sender that must interrupt a busy session
  is given `peerLevels: write` in the scenario, because unlisted is `read`.
- `ask-timeout-wiring.test.ts` - the four-way option at `index.ts:1709-1711`.

## Two things this must not do

**Do not raise the version.** N3.

**Do not make `wake` mean "delivered".** A message that is recorded and shown has
arrived; whether it interrupted is a different fact, and the sender needs both.
