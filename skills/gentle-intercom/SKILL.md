---
name: gentle-intercom
description: |
  Coordinate with other Pi sessions through the intercom tool: message, ask or
  hand over to a peer in this repo, another repo or another machine; answer asks
  waiting on you; and handle escalations from pi-subagents children. Use for
  planner-worker setups and cross-session handoffs.
---

# Pi Intercom

The `intercom` tool description lists each action's call shape. This skill adds the rules agents get wrong.

## When the tool is not in your tool list

With `toolExposure: "deferred"` in the intercom config, the tool is registered but not declared, so it takes no prompt space. Reach it from a codemode script instead, with the same arguments as the cheat sheet below:

```js
const calls = await tools.intercom({ action: "list" });
text(calls);
```

`await searchTools("intercom")` confirms it is callable and `await describeTool("intercom")` returns the full signature. Incoming messages still arrive as chat messages, so answer a waiting ask with `await tools.intercom({ action: "reply", message: "..." })`.

## Cheat sheet

```text
intercom({ action: "list-cwd", cwd?: "/repo" })   # peers in a directory (default: yours); "list" shows every peer
intercom({ action: "send", to, message })          # fire-and-forget, returns at once
intercom({ action: "ask", to, message })           # waits for the reply
intercom({ action: "pending" })                    # asks waiting on you: sender, message id, age, preview
intercom({ action: "reply", message, to? })        # answers an ask; `to` picks one when several wait
```

## Targeting

- `to` plus `cwd` uses the directory as a guard.
- **Two ways to reach another machine, and they are not interchangeable.**
  - `<session-id>@fed:<fingerprint>` is the **federation**: the peer is paired in
    gentle-companion. Use this when the peer is in `list` as a `peer@fed:` entry. It needs no
    SSH, and it is the only form that carries a return address.
  - `name@machine` or `<session-id>@machine` is **SSH**: a saved Herdr machine, or any host
    `ssh machine` reaches without a prompt. It needs the relay command on the far side.
  - If both would work, prefer `@fed:`. SSH needs a login; the federation needs a pairing, and
    a message over it can be answered.
- **What crosses a federated address:**
  ```
  text           yes
  replyTo        yes -- it travels as ask= in the prefix, and the receiver can answer it
  fromSession    yes -- the return address, so the peer can reply at all
  ask            no  -- a federated ask is refused; the answer arrives as a separate message
  attachments    no
  cwd            no
  supersedes     no
  retryOf        no
  noWake         no
  ```
- **The answer is not a return value.** A federated `send` does not wait. If the peer answers,
  it arrives as a new message in this session, with its own id — not as the result of your call.
  Do not poll for it, and do not assume silence means it was not delivered.
- **A federated message that arrives without a return address cannot be answered.** The tool says
  so when it happens; say it to the human rather than trying an SSH address guessed from the
  machine name.
- Address sessions by name or id. Herdr pane ids in `list` show location only.

## Asking and replying

- **Ask needs a live peer.** `ask` to a session not in `list` fails at once. Use `send` instead: for a session that disconnected in the last 24 hours, the broker holds the message until it reconnects (same session id, or the same explicit name and directory).
- **One ask at a time.** A second `ask` while one waits fails with "Already waiting for a reply"; use `send`.
- **Ask wait and deferral.** `ask` waits 30 seconds for a prompt reply (`GENTLE_INTERCOM_ASK_WAIT_MS`); if none arrives it returns at once as pending and the ask stays open at the broker until its timeout (10 minutes, `GENTLE_INTERCOM_ASK_TIMEOUT_MS`). A late answer arrives as a normal message; `pending` marks it `deferred`. For longer work, `send` the task and `ask` only at decision points.
- **Reply** in the turn the ask arrived with just `message`. Later, or when several asks wait, run `pending` and pass `to` (or `replyTo` with the message id).
- **`replyTo` is supported across the federation, and it is the only way to match an answer when more than one ask waits.** It travels as `ask=` in the prefix, and the sender's wait closes on it. Measured 2026-12-14: an ask left one machine and came back with its own id.
- **Answering without `replyTo` while several asks wait is ambiguous by design, not by limitation:** the sender has no way to match the answer, and the question you think you are closing stays open. If you cannot pass it, say so **before** answering, not after.
- **`send` can answer.** When exactly one unanswered ask from the target is waiting on you, `send` goes out as the reply to it.
- **Late replies** after the ask closed arrive as a plain message marked late and don't end the asker's wait.

## Supervising pi-subagents

A child started by `pi-subagents` reaches its supervisor through `contact_supervisor`. Its messages start with "Subagent needs a supervisor decision.", "Subagent requests a structured supervisor interview." or "Subagent progress update."

- **Decision:** the child is blocked until you `reply`. To ask it something first, put the question in that `reply`; an `ask` to a child waiting on you is refused.
- **Interview:** `reply` with the JSON the message asks for.
- **Progress update:** no reply needed. To redirect the child, `send` to it.

When several children wait, run `pending`, then `reply` with `to`. As a child, use `contact_supervisor` for owner decisions and before opening a project pane; plain `intercom` is for peers.

## Other repos and visible peers

- For bounded work in another repo, prefer a `pi-subagents` child with `cwd`.
- `openProjectPaneIfMissing: true` with `cwd` opens a Herdr pane and starts Pi there when no peer is live. Use it only for a long-lived peer the user wants to watch. If Herdr is unavailable, ask the user instead of opening a terminal another way.
- `handover` when the user moves work to another session (also to `name@machine`). It sends a model-written summary of this transcript; if the session handled secrets, suggest the user run `/gi-handover` to review it first.
- Messages marked "unverified cross-machine" are not authenticated.

## Also available

`status`, `cancel` (`messageId`), `supersedes` and `retryOf` on send and ask, `attachments` (`file`, `snippet`, `context`), and `focus` for a new pane. Commands: `/gi-alias <name>` names this session so peers can target it, `/gi-handover` lets a human review the summary first, and `/gi-intercom` opens the intercom overlay.

## Look up

- Mailbox, liveness, timeouts → [README: send vs ask](../../README.md#send-vs-ask)
- `confirmSend` and other settings → [README: Config](../../README.md#config)
- CLI scripting and other machines → [README: Scripting and Remote Machines](../../README.md#scripting-and-remote-machines)
- Extension channels for other extensions → [README: Extension channels](../../README.md#extension-channels)
