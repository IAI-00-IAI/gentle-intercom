---
okf_version: "0.2"
type: spec
title: Capability negotiation, and the wake decision
description: How two nodes of different vintages talk, and who decides whether a message may interrupt.
tags: [protocol, negotiation, wake, federation]
---

# Capability negotiation, and the wake decision

Two requirements, and they are one change: a message may *not* interrupt, and two nodes of different
vintages have to agree on whether that is possible before anyone relies on it.

## What exists today

```ts
broker/paths.ts:8   INTERCOM_PROTOCOL_NAME    = "pi-intercom"
broker/paths.ts:9   INTERCOM_PROTOCOL_VERSION = 1

broker/spawn.ts:77-78
  response.protocol === INTERCOM_PROTOCOL_NAME && response.version === INTERCOM_PROTOCOL_VERSION
```

**Equality, not negotiation.** A client that expects version 2 refuses a broker that answers 1, and
the other way round. That is correct for keeping vintages apart and is the thing this change replaces.

And delivery is unconditional:

```ts
index.ts:1420   pi.sendUserMessage("New intercom message above.", { deliverAs: "steer" });
```

**Injecting and receiving are the same event.** A peer with no permission can still interrupt any
session, and `deliverAs: "steer"` is the most intrusive mode there is: it lands mid-work.

## Specs

**N1. Negotiation, not equality.** A node announces what it can do; the pair uses what both can.

```jsonc
// health_ok, extended
{ "type": "health_ok", "requestId": "…", "protocol": "pi-intercom", "version": 1,
  "capabilities": ["wake", "attachments"] }
```

**N2. An absent `capabilities` means "version 1, no capabilities".** Not "unknown, try anyway". It is
what a node that predates this change sends, and it is the common case: SOFY's and LABY's nodes, and
anything still on `pi-intercom`.

**N3. The protocol version stays 1.** This adds a field; it does not change the shape of anything
that exists. Raising it would refuse every peer that has not upgraded, which defeats the point.

**N4. A capability is used only when both sides announce it.** `wake` on one side and silence on the
other means **no wake**, and the result says which side was silent:

```json
{ "wake": false, "reason": "the peer announces no capabilities; it predates them" }
```

**Not "wake disabled":** the silence is theirs, and saying so is the difference between "I turned it
off" and "they cannot say". This mirrors `offline` naming both of its causes instead of choosing one.

**W1. Three gates, ANDed, each denying by default:**

| gate | owner | protects |
| --- | --- | --- |
| origin | the sender, about itself | its own agent waking others unasked |
| destination | the receiver, by the peer's level | a peer with `read` interrupting us |
| session | the receiver, by session | a session that does not accept being cut |

`wake = origin && destination && session`. **The first denial decides**, and it is named.

**W2. The origin gate is a claim, not a proof.** The receiver cannot verify the sender's policy, so
the envelope carries `wake_requested` and the receiver applies its own two gates. A compromised peer
setting it true only reaches those two.

**W3. A message that is not injected is still recorded and still shown** — with sender, session,
timestamp and id. "Not injected" is not "lost".

**W4. Every denial names its gate and carries a remedy somebody can act on.** `Origin` is the shape
the others should have: it names the actor, the action, and that it was a choice.

## What each side must do

**Sender:** announce capabilities; set `wake_requested` only when its own policy allows; keep the
message in the envelope whether or not it may interrupt.

**Receiver:** compute the three gates; inject only when all three pass *and* the session is idle;
record and display otherwise; report `denied_by` and `denied_because`.

**Both:** with a peer that announces nothing, there is no `wake` — and the interface says why, in the
words of N4, rather than showing a control that does nothing.

## The interface side is already built

`gentle-companion` has the decision and its report (`server/src/peers.rs`, `wake_report`), including
the three reasons spelled for a person. **What is missing is that anything calls it**, because the
delivery path is here. That is the whole of this work.

## Two things this must not do

**Do not raise the version.** N3.

**Do not make `wake` mean "delivered".** A message that is recorded and shown has arrived; whether it
interrupted is a different fact, and the sender needs both.
