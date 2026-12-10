---
okf_version: "0.2"
type: log
title: A federated send — slice record
description: What unit A delivers, what was proven against a live daemon, and why the success path could not be.
tags: [protocol, federation, intercom, slice]
---

# A federated send — slice record

Unit A of "intercom talks to federated sessions": **send only**. A federated peer
cannot answer yet, so there is no `ask`. Unit B carries the channel back.

Commits: `38ee57b` (decide from the list), `d157935` (address and deliver).

## What A does

```
<sessionId>@fed:<fingerprint prefix>
```

resolved **before** the SSH target, because both contain `@` and `s@fed:ab` would
otherwise parse as a machine named `fed:ab`.

Order: resolve the peer, read its list, decide, and only then call. A refusal therefore
comes from a route the caller may already read, never from the companion's 404, which
cannot say why: the daemon answers `no such session` for no-level, not-shared,
not-readable and no-such-session alike, deliberately, because telling an unauthorised
caller whether a session exists is an oracle.

Four refusals, four remedies:

| kind | because | remedy |
| --- | --- | --- |
| `not-listed` | not shared, or no such session | ask for a share, or check the id |
| `read-only` | shared at `read` | ask for a level; the message names both |
| `unreachable` | could not ask the peer | says nothing about the session |
| `listed-but-refused` | peer answered twice and disagreed | the sharing changed between reads |

The local daemon makes the call, because the Ed25519 key that signs it must not leave
the daemon: `POST /api/federation/peers/{fingerprint}/sessions/{id}/prompt`.

A federated send carries text only. Attachments, replies, supersedes, retryOf and
noWake are refused with a sentence rather than dropped, because dropping a field
silently loses content without saying so. The success message states that no reply
will come.

`trust: "ssh-asserted"` in `cross-machine-envelope.ts:10` is a closed literal and is
**not** touched: a federated send never builds that envelope, so a new value would be
a field on a protocol that does not use it. Federated trust is already carried by the
signature the peer verifies.

## Two numbers that were wrong, and why

Both were measured, and both were wrong for the reason this cycle keeps repeating: the
subject of the measurement was not the subject of the claim.

**1. "0 peers" was measured in the wrong home.**

```
~/.gentle-shell/agent/pi-companion/peers/   0 peers    <- measured
~/.pi/agent/pi-companion/peers/             1 peer     <- the daemon's
```

`PI_COMPANION_HOME` of the running daemon is `/home/ricardo/.pi/agent/pi-companion`.
Two homes exist, each with its own `peers/`. The adapter does not read the disk -- it
speaks HTTP to `127.0.0.1:43721`, which is that daemon's admin -- so the wrong path did
not affect it, but anything that reads the registry from disk would read the empty one,
silently.

**2. "3 sessions" counted the wrong direction.**

```jsonc
// ~/.pi/agent/pi-companion/peers/d3b92f19…/meta.json  — our grant to them
{ "label": "ricardoHP", "level": "write", "endpoint": "http://192.168.2.20:43724",
  "sessions": [ 4 entries: three at write, one at read ] }

// the PC asking the HP — what they share with us
{ "fetch": "answered", "narrowed": false, "sessions": [] }
```

The grant is what **we** allow the peer. It was 3 when counted and is 4 now, because a
session was added. The list is what the peer shares with **us**, and it is empty.

## What was proven against reality

Against the live daemon, not a fake:

```
peers reales: 1 | fetch: answered | level: write | sesiones: 0
prefijo d3b92f19 -> ENCONTRADO ricardoHP
prefijo d3b9     -> ENCONTRADO
prefijo zzzz     -> NO: no registered peer has a fingerprint starting with "zzzz"
decidir inexistente -> {"allowed":false,"refusal":{"kind":"not-listed"}}
sendFederated       -> {"delivered":false,"refusal":{"kind":"not-listed"}}
```

The probe's `postPrompt` threw `Error("NO DEBERIA LLAMARSE")` and was never called.
**A refusal costs zero calls, measured against the running daemon.** That is what A
had to demonstrate.

## What was proven only against synthetic rows

The success path: `decideFederatedSend` returning allowed for a `write` session, and
`postPrompt` returning `true` yielding `delivered: true`.

**The reason is a fact about the other machine, not a gap in the module:** ricardoHP has
no Pi agent session, so it has nothing to share. Until it does, `sessions` stays empty
and every send correctly refuses at `not-listed`.

## Tests

Twenty-three in `federated-transport.test.ts`, twelve of them for addressing and
delivery. Verified by reverting: removing the `read` gate turns four red, including the
one that requires `not-listed` and `read-only` to stay distinguishable; leaving a
federated target to the SSH parser fails the addressing tests. `cross-machine-*` is
11/11, so the SSH path next to the new branch is intact.

## What B needs

A channel back. `pending_asks` is already in the peer's answer, so a federated `ask` has
somewhere to correlate without inventing a field. The open design question is whether
the peer calls us with a `replyTo` -- which needs a prompt route of our own -- or a new
request/reply route is added. Write the comparison before choosing.

## What is proven, at a glance

```
proven against reality      prefix resolution · refusal on an empty list ·
                            postPrompt never called (the probe threw if it was)
proven against synthetic    the success path
not proven                  a federated ask end to end: the HP has no live agent,
                            and reply_to does not exist on the other side yet
```

**"Proven against reality" means against the running daemon, not a fake.** The probe
that measured the refusal set its `postPrompt` to throw, and the throw never happened,
so "zero calls" is an observation and not a reading of the code.

**The two unnamed lines are the ones that make the first two believable.** A document
that lists only what works is a document nobody can check; one that names the gap and
its cause can be checked against the world and will still be right.

And the rule this slice leaves behind, which is more useful than the rule it came from:

> **A push needs an authorised destination, not an available credential.**

A dry run proves the path exists. It says nothing about whether the place at the end of
it is one we may publish to.
