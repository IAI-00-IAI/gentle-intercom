import test from "node:test";
import assert from "node:assert/strict";

import { FederatedAsks, type FederatedAskOutcome } from "./federated-asks.ts";

// Timers are injected, so these tests never wait and never depend on a clock: a deadline is a
// callback the test decides when to fire.
function harness(deadlineMs = 1000) {
  const settled: Array<{ id: string; outcome: FederatedAskOutcome }> = [];
  const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
  const asks = new FederatedAsks({
    deadlineMs,
    now: () => 0,
    timers: {
      schedule: (fn, ms) => {
        const entry = { fn, ms, cancelled: false };
        timers.push(entry);
        return entry;
      },
      cancel: (handle) => {
        (handle as { cancelled: boolean }).cancelled = true;
      },
    },
    onSettle: (ask, outcome) => settled.push({ id: ask.id, outcome }),
    peerStillReachable: () => true,
  });
  return { asks, settled, timers };
}

const ask = (id: string) => ({ id, to: "peer@fed:abcd1234", sentAt: 0 });

test("an answer settles its own wait, once", () => {
  const { asks, settled } = harness();
  asks.register(ask("a1"));
  assert.equal(asks.isWaiting("a1"), true);
  assert.equal(asks.answered("a1"), true);
  assert.deepEqual(settled, [{ id: "a1", outcome: "answered" }]);
  assert.equal(asks.isWaiting("a1"), false);
  // A second answer for the same id is not a second settlement: one ask, one outcome.
  assert.equal(asks.answered("a1"), false);
  assert.equal(settled.length, 1);
});

test("an answer for an id nobody waits on settles nothing", () => {
  // The one that prevents the worst outcome: an answer must never complete a different question.
  const { asks, settled } = harness();
  asks.register(ask("a1"));
  assert.equal(asks.answered("otro"), false);
  assert.deepEqual(settled, []);
  assert.equal(asks.isWaiting("a1"), true, "the real wait is untouched");
});

test("the deadline closes the wait, and says so", () => {
  const { asks, settled, timers } = harness(1000);
  asks.register(ask("a1"));
  assert.equal(timers.length, 1);
  assert.equal(timers[0]!.ms, 1000, "the deadline is the configured one");
  timers[0]!.fn();
  assert.deepEqual(settled, [{ id: "a1", outcome: "timed-out" }]);
  assert.equal(asks.isWaiting("a1"), false);
});

test("an answer that arrives after the deadline does not resurrect the wait", () => {
  const { asks, settled, timers } = harness();
  asks.register(ask("a1"));
  timers[0]!.fn();
  assert.equal(asks.answered("a1"), false, "a late answer is not this wait's answer");
  assert.equal(settled.length, 1, "and it does not produce a second outcome");
});

test("settling cancels the timer, so a settled ask cannot also time out", () => {
  const { asks, timers } = harness();
  asks.register(ask("a1"));
  asks.answered("a1");
  assert.equal(timers[0]!.cancelled, true);
});

test("shutdown settles everything: these waits do not survive it", () => {
  // Measured 2026-12-13: an ask in flight is lost on restart, on both sides. Pretending the
  // wait is still there after one would leave the sender waiting for something already gone.
  const { asks, settled } = harness();
  asks.register(ask("a1"));
  asks.register(ask("a2"));
  assert.equal(asks.list().length, 2);
  asks.settleAll("timed-out");
  assert.equal(asks.list().length, 0);
  assert.deepEqual(settled.map((entry) => entry.id).sort(), ["a1", "a2"]);
});
