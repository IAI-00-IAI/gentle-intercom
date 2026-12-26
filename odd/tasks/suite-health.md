# Suite health: flaky deferred-ask test, pre-existing failures, hang

Two branches off main `92748ce` (Forgejo only, no tag, no version bump):

- `fix/flaky-deferred-ask-test` (`c0d03fe`): test-only fix for the parallel-load race in
  `a deferred ask frees the pair: reverse ask allowed and the reply still closes it`
  (`src/intercom.integration.test.ts`). It used `once(planner, "message")` and could catch
  the reverse ask's own `back?` message instead of the late reply; it now collects planner
  messages and waits for the sent reply id with `waitForReplyMessage`.
- `fix/suite-pre-existing-failures`: diagnosis and fixes for the 10 pre-existing failures
  and open-handle hardening.

## Specs

- S1: The deferred-ask test waits for the reply by message id (no product change).
- S2: Herdr live snapshot contract: diagnose the failure; when Herdr reports no
  `agent_session` on any pane (Herdr 0.9.5 without the `pi` integration installed), the
  product falls back to the launch pane id instead of declaring a live pane missing; the
  live contract test skips with that reason and still fails when some panes report sessions
  but the target one is absent.
- S3: `human-priority.pi.test.ts`: configure `peerLevels: [{peer:"planner", level:"write"}]`
  (default peer level is `read`, which denies wake/steer by design), like the other
  integration tests.
- S4: `file attachments pinned on send`: fixture temp dir lives inside the sender workspace
  (the freshness pin only hashes paths inside the workspace).
- S5: `confirmSend decline...`: cross-machine (SSH) ask targets get the guidance
  "Cross-machine ask is not supported. Use send to <to>; ..." again; non-federated,
  non-SSH `@` targets still report the federated address shape error.
- S6: Federated reply resolves a pending ask by its `correlationId` (`ask=` the sender
  minted), not only by the internal `fingerprint:ask` key; two peers with the same
  correlation id need `to` and are rejected as ambiguous without it.
- S7: `busy non-interactive sessions` test updated to the broker's current policy: asks to
  a busy session are refused at the source with `E_TARGET_BUSY`, no abort, no injection.
- S8: Ask wait and reconnect/startup timers are `unref`'d so a pending waiter or timer
  cannot hold the process (and the test runner) alive for the ask timeout.

## Tasks

- T1: `fix/flaky-deferred-ask-test` — S1.
- T2: `fix/suite-pre-existing-failures` — S2–S8.

## Log

- L1 (2026-12-25): ORQ relays Ricardo's "vamos con las deudas": stabilize the flaky
  deferred-ask test and investigate/fix the 10 pre-existing failures plus the ~600 s hang at
  the end of the full suite in `intercom.integration.test.ts`.

### Diagnosis

- herdr-location live test: environment. `herdr 0.9.5` on ricardoPC has the `pi` agent
  integration not installed (`herdr integration status`: `pi: not installed`), so the live
  snapshot carries no `agent_session` on any pane. The test asserted the field exists.
- human-priority (5): test stale. The extension config only set `busyDelivery`; default peer
  level is `read`, so `wake=false` and the held peer is injected with `{triggerTurn:false}`
  (deferred), never steering. Granting `planner` level `write` (as other integration tests
  do) restores the expected steering ordering.
- attachments pin: test stale. The fixture wrote files under `/tmp`, outside the sender
  workspace, and `isPinnablePath` confines the sha256 pin to the workspace.
- confirmSend decline: product regression from the federation ask commit (2cb061c) that
  replaced the SSH-ask guidance with the federated-address error.
- federated prompt reply: product gap. The input handler stores the ask under
  `fingerprint:ask` with `correlationId: ask`, but `resolveReplyTarget` only matched the key.
- busy non-interactive auto-reply: test stale. The broker refuses asks to a busy session at
  the source with `E_TARGET_BUSY`; the auto-reply path is unreachable when status is busy.
- hang: not reproduced on this host (full suite exits in ~100 s). Likely an unsettled
  ask/reply wait (10 min ask timeout) or reconnect timer keeping the test process alive
  after a failing test; hardened with `unref`.
