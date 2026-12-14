import test from "node:test";
import assert from "node:assert/strict";

import { buildFederatedPending, federatedPendingOf } from "./federated-pending.ts";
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
