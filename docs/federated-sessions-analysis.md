---
okf_version: "0.2"
type: analysis
title: Talking to federated sessions from intercom
description: What the broker needs from a session, what federation already gives, and why a prompt is not yet a conversation.
tags: [protocol, federation, intercom, design]
---

# Talking to federated sessions from intercom

Ricardo: *"que los agentes se puedan comunicar entre ellos, entre las sesiones del
propio servidor y también con las federadas"*.

The broker learns a second transport -- the companion's federation -- beside SSH.
Discarded: exposing a peer's sessions with their transcript and treating them as
local, because the federated feed is **projected** (a whitelist: text, tool, failure;
no `cwd`, no paths, no arguments) and **"a projected feed is not a transcript"**.
Intercom needs the transcript. Two contracts over the same resource.

This document is an analysis. It answers three questions before any code.

## 1. What the broker needs from a session

| what | where | shape |
| --- | --- | --- |
| a `sessionId` | `broker/protocol.ts:249` `isSessionId` | intercom's own uuid, **not** Pi's |
| **a registered, live socket** | `broker/broker.ts:377` `this.sessions.get(sessionKey)` | **delivery is to a registered socket; there is no path to a file** |
| the envelope with `replyTo` / `expectsReply` | `protocol.ts:144,152` | **bidirectional by contract** |
| the body | `index.ts:1516` `content.text + attachmentText` | text + attachments |

**The second row decides everything.** The broker does not write to disk: it delivers
to a socket in its `sessions` map. A federated session is not in that map, and there
is nowhere to put it without inventing a transport.

## 2. What federation gives today

| route | returns | where |
| --- | --- | --- |
| `GET /federation/sessions` | names + level, already narrowed (S4) | `main.rs:1092` |
| `GET /federation/sessions/{name}/activity` | projected feed | `main.rs:1834`, fields at `1646` |
| `POST /federation/sessions/{name}/prompt` | `{"text": …}` → `command_tx` → acknowledgement | `main.rs:1713` |

**And the measurement that closes it:** the client returns
`Result<(), CallFailure>` — `federation_client.rs:500`. Unit. No body, no reply, no
correlation id.

What is missing:

1. **Names are not `sessionId`s.** `/sessions` returns names; intercom addresses by
   `sessionId`. No table joins them.
2. **No route carries a reply back.** The prompt is `command_tx.send(…)` and an
   acknowledgement.
3. **Two vocabularies for identity**: `from.name` / `from.id` against a fingerprint.

## 3. It is a prompt, not a conversation

`POST /prompt` writes text and returns an acknowledgement. `sessions_prompt` returns
`()`. There is no channel back.

The feed does not substitute for a reply: it is a projection (`kind`, `delta`) with no
`cwd`, no paths and no arguments -- by design. Intercom needs `bodyText` and
`replyTo`; a projected feed cannot fill an envelope.

**So today only *writing a prompt* is possible, and without a reply there is no `ask`
-- and `ask` is half of intercom.**

## The fourth gate is two questions

`decideWake` takes `peerLevel` from `intercom.json`. A federated peer has a **second**
level, in its registry (`/federation/sessions` returns it per session). Two sources
for one question: **the more restrictive must win**, the same way
`effective_session_level` intersects the global level with the session level
(`main.rs:1746`). A level must not be raised through a side door.

And a gate intercom does not have: **`reachable`**. The broker delivers to registered
sockets, so a federated peer that is down is not "it arrived and it declined" -- the
same distinction as `NotRun` against `Failed`.

## Proposal, in two units

**A. `send` only, never `ask`.** Use what exists: `POST /prompt` plus its
acknowledgement. An `ask` to a federated peer is refused naming the cause ("this peer
cannot answer yet") -- the same rule as `offline` naming both of its causes. No new
protocol. Needs the name→`sessionId` table first, or there is nobody to address.

**B. Federated `ask`.** Needs a channel back: either the peer calls us with a
`replyTo` (and then we need a prompt route of our own), or a new request/reply route.
A unit of its own; it touches the protocol on both sides.

## Open decisions

1. **Is A acceptable with `send`-only, or is intercom without `ask` not worth it?**
   A is one unit; A+B are two and the second changes the protocol on both sides.
2. **Who owns the name table** -- the companion, which has the names, or intercom? The
   companion means an HTTP round trip inside a local delivery.
3. **When the federated level and the `intercom.json` level disagree, does the more
   restrictive win?** Proposed: yes, for the same reason `effective_session_level`
   intersects.

No code until decision 1.
