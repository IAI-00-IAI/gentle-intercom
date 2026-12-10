---
okf_version: "0.2"
type: analysis
title: The return channel for a federated ask
description: Two ways to carry a reply back across federation, compared before choosing.
tags: [protocol, federation, intercom, design]
---

# The return channel for a federated ask

Slice A delivers a prompt and refuses to pretend it is a conversation. B needs the
reply. This is the comparison ORQ asked for, written before choosing.

## What already exists

Intercom's `ask` is **not a synchronous RPC**. Locally it is a message with
`expectsReply`, and the answer arrives later as another message carrying `replyTo`.
The broker does not hold a call open; it routes two messages and the reply tracker
joins them.

Federation already has both directions of the same route:

| direction | route | access |
| --- | --- | --- |
| we prompt a peer | `POST /api/federation/peers/{fp}/sessions/{id}/prompt` (local, signs) | — |
| a peer prompts us | `POST /federation/sessions/{id}/prompt` (`FederationRoute`, `main.rs:1103`) | `Write` |

So the peer can already reach a session of ours. **The return channel is not missing a
route; it is missing a field.**

## Option 1 — the reply travels the same way as the question

B replies by sending a federated prompt back to A, exactly as A reached B. Intercom's
reply is already a new message with `replyTo`, so the shape matches what exists.

**What it needs:** `replyTo` (and the ask id it answers) has to survive
`POST /federation/sessions/{id}/prompt`, whose body is `{"text": …}` today. That is one
optional field on a route the companion already owns.

**Costs, stated plainly:**

- **Correlation rides in the payload**, so it is either a real field or it is in the
  text. In the text it is fragile: a model can rewrite it, and nothing validates it.
  A field is the honest version, and it is a small protocol addition on the companion
  side.
- **It is asynchronous**, with no timeout semantics of its own. That is not a defect
  here: it is how local `ask` already behaves, and the reply tracker is where waiting
  is already modelled.
- **It is symmetric**, so there is one mechanism to reason about, not two.

## Option 2 — a request/reply route

`POST /federation/sessions/{id}/ask` holds the call open and returns the reply.

**Costs:**

- **A new route plus waiting semantics**: timeout, what happens if the session is busy,
  what a cancelled ask means, and who owns the correlation while the call is open.
- **It blocks a connection for as long as a model takes to answer**, which is minutes,
  on a link that also carries the feed.
- **It has no local equivalent**, so intercom would need a second way to model `ask`,
  one for local peers and one for federated ones. Two mechanisms for one concept is the
  divergence this cycle keeps paying for.

## The asymmetry that decides it

`pendingAsks` in the peer's session list is **present when the peer said, absent when it
did not, and `0` when none are open** (`main.rs:1628`). That is the `NotRun`/`Failed`
distinction applied to asking, and it exists because the local model already tracks open
asks per session.

Option 1 can use it as-is: an ask is an open ask on the peer until its reply arrives,
and the count is visible without any new endpoint. Option 2 would need its own notion of
"an ask in flight that is not yet an open ask".

## Recommendation

**Option 1**, with one condition: **`replyTo` is a field, never embedded in the text.**
A correlation id inside free text is a value nobody validates, and the first time a
model rewrites it the reply silently detaches — which is the shape of every defect this
cycle has corrected.

That makes B's work: **one optional field on the peer's prompt body, and using the
existing reply tracker.** No new route, no held connection, one mechanism for `ask` in
both directions.

**Open question for whoever owns the daemon:** is adding `replyTo` to
`/federation/sessions/{id}/prompt` acceptable, or does the body stay `{"text"}`? That
decides whether B is a small unit or a protocol change, and it is not ours to decide.

## Implemented: the sending half, and the half that is not ours

`replyTo` now travels as its own field:

```
{"text":"hola","replyTo":"ask-42"}      with a correlation
{"text":"hola"}                         absent, which means "I expect no reply"
```

Three properties, each with a test: it is a field and never inside the text; absent
means a send and not a reply to nobody; and it is validated against the peer's own
alphabet (1-64 of `[A-Za-z0-9_-]`, `main.rs:4955`) before anything is sent, so a bad
correlation is refused with the reason instead of becoming a `not-listed` about a
session nobody asked about.

**The half that is not ours, and it matters:** the peer's prompt body is

```rust
#[derive(serde::Deserialize)]
struct Prompt { text: String }
```

with no `deny_unknown_fields`, so **today `replyTo` is silently discarded** on arrival.
The field is sent correctly and dropped at the far end. Until that struct grows the
field and carries it to the session, asking over federation is still a send with
extra bytes -- and nothing reports it, because an ignored field is not an error.

That is the same shape as every defect this cycle corrected, now on a protocol
boundary: the sender is right, and the receiver says nothing.
