---
type: Handoff
title: Capability negotiation and wake — tests first, and what they cannot prove
description: "Seven contract cases exercised from literal wire JSON, four against the real reader, and the two findings that matter before any implementation exists."
tags:
  - intercom
  - protocol
  - negotiation
  - wake
sources:
- "docs/negotiation-and-wake.md @ b603662"
- "broker/spawn.ts isBrokerHealthOkMessage (the real reader)"
- "Media en ricardoPC, 2026-12-06"
status: active
generated:
  by: agent:laby
  at: '2026-12-06T00:00:00Z'
author: LABY
revision: 1
decided_by: Ricardo
language: en-EN
failure_mode: "If the fixtures in broker/negotiation.test.ts are ever replaced by output of a constructor in this repo, these tests stop proving anything. They must stay literal JSON copied from the contract."
---

# Capability negotiation and wake

## Status update, 2026-12-19

**The code moved past this handoff on the same day it was written**, and the
documents below describe the pre-22:03 tree:

- **The gates ARE wired** — `index.ts:1648` calls `decideWake`
  (origin → destination → session), landed `d33d411`/`df66243`/`200644f`.
  The `deliverAs: "steer"` at index.ts:1710 is the Pi < 1.2.0 idle-wake
  fallback, outside the gates by design.
- **The reader no longer refuses by equality** — `isBrokerHealthOkMessage`
  went from `=== 1` to `typeof version === "number"` in `200644f`, 48 minutes
  after my test pinned the opposite. That test was wrong and is now inverted:
  the reader accepts a newer numeric version; N3 is about **we still announce
  1** (`capabilities.test.ts:38`), not about refusing a peer's version.
- **`negotiate`/`readCapabilities` exist for real** in `broker/capabilities.ts`;
  my tests now import the real module instead of a local reimplementation.
- **Gap noted by SOFY**: `negotiate()` and `peerCapabilitiesFor()` exist and
  are tested, but **no consumer calls them** — the wake chain does not consult
  capabilities yet.
- **The protocol document is being rewritten by SOFY** (its owner), with
  ORQ's `b603662` kept as reference.

18 tests, all passing (was 15; the 3 added cover a capability we do not
announce, `readCapabilities` on an unusable list, and N3 as our own version).

## The four cases ORQ asked for, plus three

`broker/negotiation.test.ts` — 11 tests, `npx tsx --test broker/negotiation.test.ts`.

**Fixtures are literal JSON**, copied from the contract, never produced by a
function in this repo. A fixture built by the same code that reads it certifies
the code against itself.

| Case | Test | Expectation |
|---|---|---|
| 1. v1-pure broker, capable client | reports the peer's silence | `wake: false`, reason names the peer |
| 2. a lying announcement | `wake: true` — **believed, not verified** | pinned as a known gap (W2) |
| 3. absent-for-age vs absent-for-deletion | indistinguishable | recorded, because it is true |
| 4. `health_ok` after the first message | denies | safe default, never "allow so it works" |
| both announce wake | passes | the only path to `wake: true` |
| we announce nothing | `wake: false` | says whose silence it is |
| no `gentle-intercom` on the peer | `wake: false` | Ricardo's case, named |
| a v1-pure peer | **delivered** | must still reach us, just cannot wake |
| before `health_ok` | **delivered**, no wake | denying delivery here would be a regression |
| wake vs delivery | two facts | never collapsed into one boolean |

## Four tests against the real reader

`isBrokerHealthOkMessage` from `broker/spawn.ts`, not a reimplementation:

- accepts a v1-pure `health_ok` — proves the fixtures match what the code consumes
- accepts a modern one, **ignoring** `capabilities` — a new field must not make it refuse
- **rejects `version: 2`** — which is why N3 (keep version 1) is load-bearing
- rejects a mismatched `requestId`

## Two findings worth having before any code exists

**1. The version check is equality, and N3 depends on it.**

```ts
response.version === INTERCOM_PROTOCOL_VERSION   // broker/spawn.ts:79
```

Adding `capabilities` while keeping `version: 1` is what lets a modern broker
talk to a v1-pure client. Raising it would refuse every un-upgraded peer, which
is the opposite of the intent.

**2. Case 2 cannot be closed in this layer.** A peer that announces `wake` and
cannot do it is believed. W2 says a claim is not a proof, and the receiver
applies its own two gates — so the blast radius is bounded, but the claim itself
is unverifiable. The test pins `true` deliberately so nobody later assumes it
was checked.

## A pre-existing failure, not caused by this work

`broker/spawn.test.ts` fails on this machine, with or without these tests:

```
ERR_MODULE_NOT_FOUND
file:///media/home1/Trabajo/IAI/gentle-intercom/node_modules/...
```

**The absolute path is `/media/home1/`, which is not this machine's layout.**
A test that resolves paths from the checkout and then runs in a temp directory
is measuring the checkout's origin, not its behaviour. Reproduced with the new
file stashed, so it is not a regression.

## What is not here

The protocol design is SOFY's. The daemon-side decision and its report already
exist (`server/src/peers.rs`, `wake_report`) — what is missing is that anything
calls it, and that lives on the delivery path, not here.

## The trap when wiring the gates: delivery is not wake

ORQ's warning, and now four tests:

**A peer that announces no capabilities must still reach us.** It simply cannot
interrupt. Denying *delivery* on absent capabilities would break the most common
case — a v1 peer is exactly the peer that announces nothing.

**The race and this are opposites.** Before `health_ok` arrives, denying *wake*
is safe. Denying *delivery* there would be a regression, because delivery works
today and wake does not exist yet.

```
              before health_ok      v1-pure peer
delivery      yes                   yes          ← never depends on capabilities
wake          no (safe default)     no           ← never granted on silence
```

Pinned by four tests, including one that asserts the two fields stay two facts
rather than collapsing into one boolean.

## A denied wake must never interrupt (fixed 2026-12-19)

SOFY read it in the code, I reproduced it with a failing integration test:

```
busy session (isIdle false, hasUI true) + agent_start + planner.send(noWake: true)
  delivered: true                ← correct: denied wake is not denied delivery
  options:   { deliverAs: "steer" }   ← WRONG: it interrupted the running turn
```

`index.ts:1698` resolved to `{ deliverAs: "steer" }` whenever `startTurn` and
`trigger` were false — which is exactly the denied case. It hit two gates: the
origin one (`noWake`) and the destination one (`read` peer, busy session) — the
gate that exists to stop a read peer interrupting did not stop it.

**Fix** (SOFY's design): the denied case now sends `{ triggerTurn: false }`.
Pi appends it when idle and defers it to the end of the turn when busy — shown
either way, never an interruption. `steer` is left only for the permitted path:
busy with `wake === true`.

**And the legacy branch was ungated.** `2930435` (Dec 10) made `triggerContext`
exist whenever the session is idle, so the Pi < 1.2.0 branch (a `sendUserMessage`
wake) began firing even when the gates denied. Before that commit the context
was only defined when `trigger` was true, which already required the wake gates.
`index.ts:1708` now asks `wantsWake` too; the existing `noWake idle` test (red
on HEAD before this change, verified with `git stash`) passes again.

Tests added in `intercom.integration.test.ts`:

- denied wake in a busy session → `{ triggerTurn: false }`
- a `read` peer cannot interrupt a busy session (destination gate)
- a `write` peer may still interrupt a busy session when it asks (`steer`)
- `noWake` idle pin updated from `{ deliverAs: "steer" }` to `{ triggerTurn: false }`

## Open question for ORQ

The tests pin the contract. **They do not yet drive the delivery path**, because
that path is unconditional today:

```ts
index.ts:1420   pi.sendUserMessage("New intercom message above.", { deliverAs: "steer" });
```

Wiring the three gates in is the next step, and it changes behaviour for every
peer. Worth doing once the contract is settled with SOFY.
