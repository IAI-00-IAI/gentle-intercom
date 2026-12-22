import test from "node:test";
import assert from "node:assert/strict";

import { buildFederatedPending, federatedPendingOf } from "./federated-pending.ts";
import { FederatedAsks } from "./federated-asks.ts";
import { ReplyTracker } from "./reply-tracker.ts";
import type { IntercomContext } from "./reply-tracker.ts";

const session = (id: string) => ({ id, cwd: "/r", model: "m", pid: 1, startedAt: 0, lastActivity: 0 });
const context = (over: Partial<IntercomContext>): IntercomContext => ({
  from: session("aaaa@fed:aaaaaaaa"),
  message: { id: "ask-1", timestamp: 0, content: { text: "x" }, expectsReply: true },
  receivedAt: 0,
  ...over,
});

test("a federated pending ask is identified by fingerprint and ask", () => {
  const entry = federatedPendingOf(context({ pendingKey: "aaaaaaaa:ask-1", correlationId: "ask-1" }));
  assert.deepEqual(entry, { peer: "aaaaaaaa", ask: "ask-1", session: "aaaa@fed:aaaaaaaa" });
});

test("a local ask is not a federated pending ask", () => {
  // No composite key: local questions keep their own id, and counting them here would make the
  // federated badge light up for something the peer never sent.
  assert.equal(federatedPendingOf(context({})), null);
});

test("two peers with the same ask are two entries, not one", () => {
  const list = buildFederatedPending([
    context({ pendingKey: "aaaaaaaa:ask-1", correlationId: "ask-1" }),
    context({ pendingKey: "bbbbbbbb:ask-1", correlationId: "ask-1", from: session("bbbb@fed:bbbbbbbb") }),
  ]);
  assert.equal(list.length, 2, "the collision that Map.set hid is visible here");
  assert.deepEqual(list.map((entry) => entry.peer), ["aaaaaaaa", "bbbbbbbb"]);
});

test("the same state always produces the same bytes", () => {
  const a = buildFederatedPending([
    context({ pendingKey: "bbbbbbbb:ask-1", correlationId: "ask-1" }),
    context({ pendingKey: "aaaaaaaa:ask-2", correlationId: "ask-2" }),
  ]);
  const b = buildFederatedPending([
    context({ pendingKey: "aaaaaaaa:ask-2", correlationId: "ask-2" }),
    context({ pendingKey: "bbbbbbbb:ask-1", correlationId: "ask-1" }),
  ]);
  assert.deepEqual(a, b, "a console redrawing on every publish should not see churn");
});

test("nothing pending is an empty list, which is a count of zero", () => {
  // Zero and absent are different facts, and the daemon already distinguishes them on purpose.
  assert.deepEqual(buildFederatedPending([]), []);
});

test("an inbound federated ask is counted even when its message id is already the composite key", () => {
  // The real path, reproduced: index.ts sets message.id to `<fingerprint>:<ask>` and does not pass
  // a separate key, so `pendingKey` used to stay unset and this entry was filtered out -- the
  // console showed [] with a question waiting. Measured 2026-12-15 in the field.
  const tracker = new ReplyTracker();
  tracker.recordIncomingMessage(
    session("HP_new0@fed:d3b92f19"),
    { id: "6f6285b6:fed-mxonnda0-yxgib2", timestamp: 0, content: { text: "sigues?" }, expectsReply: true },
    0,
    { correlationId: "fed-mxonnda0-yxgib2" },
  );
  const list = buildFederatedPending(tracker.listPending(1));
  assert.equal(list.length, 1, "the pending ask must reach the console");
  assert.deepEqual(list[0], { peer: "6f6285b6", ask: "fed-mxonnda0-yxgib2", session: "HP_new0@fed:d3b92f19" });
});

test("an outbound wait is not an inbound ask, and never appears here", () => {
  // FederatedAsks holds the questions this session is waiting on. Counting them would light the
  // badge for a question the peer has not been asked by anyone else.
  const asks = new FederatedAsks({
    deadlineMs: 1000,
    timers: { schedule: () => ({}), cancel: () => undefined },
    onSettle: () => undefined,
    peerStillReachable: () => true,
  });
  asks.register({ id: "fed-mine", to: "peer@fed:abcd1234", sentAt: 0 });
  assert.equal(buildFederatedPending([]).length, 0, "the count comes from the tracker, not from the outbound waits");
  assert.equal(asks.list().length, 1, "and the outbound one is still tracked where it belongs");
});
