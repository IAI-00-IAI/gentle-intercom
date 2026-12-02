---
okf_version: "0.2"
type: Reference
title: "gentle-intercom protocol and its five defects"
description: "What the broker and the client say to each other, and the five defects found in that contract. Written by whoever fixed them; the structure is here, the content is theirs."
tags: [intercom, protocol, defects, broker]
status: outline-for-author
author: ORQ
generated: 2026-12-02
---

# gentle-intercom: protocol and defects

> **This file is an outline, not a document.** The structure is here so the content can be
> written once, by the person who fixed the defects. Filling it in is SOFY's job.
>
> **Why her and not the coordinator:** she found the five defects by reading the code and
> measuring. A summary written by someone else is a summary of a summary, and the
> `fichero:línea` references are the only part of this document that has value.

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

<!-- SOFY: how a client finds the broker, and what it checks before trusting it. -->

The relevant check is `broker/spawn.ts:77`: a broker is reused only when its health reply
carries the expected `protocol` and `version`. **A different protocol starts a second
broker instead of hijacking the first.** That is why a rename can coexist with the old
channel.

## 2. The five defects

<!-- SOFY: one section per defect. For each: the symptom as observed, the mechanism with
     file:line, the fix, and the test that would fail if the fix were reverted. -->

**2.1 Reused PID.**
<!-- identity by process start time, not by number -->

**2.2 The blocked flag with no key.**
<!-- sessionHeldBlocked cleared only by a successful connection -->

**2.3 The three cleanups.**
<!-- the invariant that ties them -->

**2.4 The spawn lock, both directions.**
<!-- why one direction was not enough -->

**2.5 The attachment oracle.**
<!-- attachment-freshness.ts: absolute paths, hashing, and the symlink case -->

## 3. Cross-machine, which already exists

<!-- SOFY: what cross-machine-*.ts does today, and what it does NOT do. This matters
     because the federation designs assume it can be extended, and that assumption has
     not been measured. -->

The three modules and their three test files exist. **Neither of us has run them between
two real machines.**

## 4. What does not exist yet

**Federation.** No `peers/`, no level, no handshake over the tunnel. The three designs are
in `gentle-companion/docs/federation-design*.md` and are **designs, not code**.

**One measured fact that shapes any federation work here:**

```
TAILCAT_PEER_KEY does not reach a proxied port.
Measured twice, independently: KEY=NULL;ADDR=NULL and PEER_KEY=<absent>.
```

So identity cannot come from the transport. **Whoever writes §4 has to say how a peer
proves who it is**, and it cannot be a header.

## 5. Six lines that prevent the failure we already had

<!-- SOFY: keep this section. It is the cheapest thing in the document. -->

```
Without npm install the broker does not start, and the CLI dies with
ERR_MODULE_NOT_FOUND. That reads as "intercom is down" and is not: it is a
missing dependency after a fresh clone. Say it before the reader debugs a
working system.
```

## 6. Verified, and not

Every claim in this document carries `file:line` or the command that produced it.
**Anything not verified gets `[?]`.** A plausible sentence with no measurement is the
defect this team spent a week chasing.
