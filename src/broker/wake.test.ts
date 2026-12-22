/**
 * The wake decision: three gates, ANDed, each denying by default.
 *
 * The tests pin the two things a wrong implementation gets wrong: which gate
 * decided (so the operator is sent to the right remedy) and that a refused message
 * is still a delivery.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { decideWake, refuseDelivery } from "./wake.ts";

const requesting = { wakeRequested: true, peerLevel: "write" as const, sessionAcceptsInterrupt: true, sessionIsIdle: false };

test("all three gates passing is the only way to a wake", () => {
  assert.deepEqual(decideWake(requesting), { wake: true });
});

test("a sender that did not ask denies at origin, and the reason blames nobody else", () => {
  const decision = decideWake({ ...requesting, wakeRequested: false });
  if (decision.wake) return assert.fail("a silent sender must not wake anyone");

  assert.equal(decision.gate, "origin", "the first gate decides, so a silent sender is not blamed on us");
  assert.match(
    decision.because,
    /sending agent did not request/,
    "the reason must name whose policy kept the message quiet",
  );
});

test("a read-only peer denies at destination, even when it asked", () => {
  const decision = decideWake({ ...requesting, peerLevel: "read" });
  if (decision.wake) return assert.fail("a read peer must not interrupt");

  assert.equal(decision.gate, "destination");
  assert.match(decision.because, /"read"/, "the reason must name the level that is not enough");
  assert.match(decision.because, /"write"/, "and the level that would be");
});

test("write and admin may interrupt; read may not", () => {
  assert.equal(decideWake({ ...requesting, peerLevel: "write" }).wake, true);
  assert.equal(decideWake({ ...requesting, peerLevel: "admin" }).wake, true);
  assert.equal(decideWake({ ...requesting, peerLevel: "read" }).wake, false);
});

test("a session that does not accept interruption denies at session", () => {
  const decision = decideWake({ ...requesting, sessionAcceptsInterrupt: false });
  if (decision.wake) return assert.fail("a closed session must not be cut");

  assert.equal(decision.gate, "session");
  assert.match(decision.because, /this session does not accept/, "the reason must point at the session");
});

test("the gates are ordered, and the first denial is the one reported", () => {
  // A silent sender with a read-only peer and a closed session: three denials at once.
  const decision = decideWake({
    wakeRequested: false,
    peerLevel: "read",
    sessionAcceptsInterrupt: false,
  });
  if (decision.wake) return assert.fail("nothing should pass");

  assert.equal(
    decision.gate,
    "origin",
    "reporting a receiver gate for a message nobody requested would blame the wrong side",
  );
});

test("each gate's denial is distinguishable, because each has a different fix", () => {
  const gates = new Set([
    (decideWake({ ...requesting, wakeRequested: false }) as { gate: string }).gate,
    (decideWake({ ...requesting, peerLevel: "read" }) as { gate: string }).gate,
    (decideWake({ ...requesting, sessionAcceptsInterrupt: false }) as { gate: string }).gate,
  ]);
  assert.equal(gates.size, 3, "three owners, three remedies: the gate must not collapse");
});

test("a refused message is still a delivery, not a loss", () => {
  const decision = decideWake({ ...requesting, peerLevel: "read" });
  if (decision.wake) return assert.fail("a read peer must not interrupt");

  const delivery = refuseDelivery(decision);
  assert.equal(delivery.interrupt, false, "it must not interrupt");
  assert.equal(delivery.decision.gate, "destination", "and it must carry why, with the record");
});

test("wake never means delivered: the two facts are separate", () => {
  const denied = decideWake({ ...requesting, peerLevel: "read" });
  assert.equal(denied.wake, false);

  const delivery = refuseDelivery(denied as Extract<typeof denied, { wake: false }>);
  assert.equal(
    delivery.interrupt,
    false,
    "a message that is recorded and shown has arrived; whether it interrupted is a different fact",
  );
});

test("a read peer may wake an idle session, because there is no turn to interrupt", () => {
  const decision = decideWake({
    wakeRequested: true,
    peerLevel: "read",
    sessionAcceptsInterrupt: true,
    sessionIsIdle: true,
  });

  assert.deepEqual(
    decision,
    { wake: true },
    "despertar una sesion dormida no interrumpe nada; exigir write para eso dejo el canal mudo",
  );
});

test("but a read peer still may not interrupt a running turn", () => {
  const decision = decideWake({
    wakeRequested: true,
    peerLevel: "read",
    sessionAcceptsInterrupt: true,
    sessionIsIdle: false,
  });

  assert.equal(decision.wake, false);
  if (decision.wake) return;
  assert.equal(decision.gate, "destination", "el nivel protege el turno, y solo hay turno cuando no esta idle");
});

test("an idle session still refuses when the sender did not ask", () => {
  const decision = decideWake({
    wakeRequested: false,
    peerLevel: "write",
    sessionAcceptsInterrupt: true,
    sessionIsIdle: true,
  });

  assert.equal(decision.wake, false);
  if (decision.wake) return;
  assert.equal(decision.gate, "origin", "la puerta del emisor no depende de la idle-ness del receptor");
});
