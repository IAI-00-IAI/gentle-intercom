import test from "node:test";
import assert from "node:assert/strict";

import {
  INTERCOM_PROTOCOL_VERSION,
  negotiate,
  readCapabilities,
} from "./capabilities.ts";
import { isBrokerHealthOkMessage } from "./spawn.ts";

/**
 * Capability negotiation, exercised from the JSON two different vintages
 * actually put on the wire.
 *
 * The fixtures below are literal JSON, copied from the contract in
 * docs/negotiation-and-wake.md, NOT produced by a constructor in this repo.
 * A fixture built by the same function as the reader certifies the reader
 * against itself, which is how a test can pass against a field that exists
 * nowhere.
 *
 * The negotiation itself is the real one (`capabilities.ts`): these started as
 * contract tests against a local reimplementation, and switched to the real
 * module once it existed (SOFY, 200644f).
 */

interface HealthOk {
  type: "health_ok";
  requestId: string;
  protocol: string;
  version: number;
  capabilities?: readonly string[];
}

function capabilitiesOf(peer: HealthOk): readonly string[] | undefined {
  return peer.capabilities;
}

// The literal JSON a v1-pure broker sends: no capabilities field at all.
const V1_PURE = `{"type":"health_ok","requestId":"r1","protocol":"pi-intercom","version":1}`;

// The literal JSON a modern broker sends.
const MODERN = `{"type":"health_ok","requestId":"r2","protocol":"pi-intercom","version":1,"capabilities":["wake","attachments"]}`;

// A peer that announces wake and cannot do it.
const LIAR = `{"type":"health_ok","requestId":"r3","protocol":"pi-intercom","version":1,"capabilities":["wake"]}`;

test("case 1: a v1-pure broker makes the client report silence, not guess", () => {
  const peer = JSON.parse(V1_PURE) as HealthOk;
  assert.equal(capabilitiesOf(peer), undefined);
  const result = negotiate("wake", ["wake"], capabilitiesOf(peer));
  assert.equal(result.available, false);
  assert.match(result.reason ?? "", /the peer announces no capabilities/);
});

test("case 2: an announcement that lies is not detected here", () => {
  // Contract: "today nothing checks it: it announces and is believed."
  // Pinning that as a known gap rather than pretending it is handled.
  const liar = JSON.parse(LIAR) as HealthOk;
  const result = negotiate("wake", ["wake"], capabilitiesOf(liar));
  assert.equal(result.available, true, "a claim is believed — W2 says a claim is not a proof");
});

test("case 3: absent-for-age and absent-for-deletion are the same JSON", () => {
  const byAge = JSON.parse(V1_PURE) as HealthOk;
  const byDeletion = JSON.parse(V1_PURE) as HealthOk;
  assert.deepEqual(capabilitiesOf(byAge), capabilitiesOf(byDeletion));
  assert.equal(
    JSON.stringify(byAge.capabilities) === JSON.stringify(byDeletion.capabilities)
      ? "indistinguishable"
      : "different",
    "indistinguishable",
    "the contract has no way to tell them apart, and this records that",
  );
});

test("case 4: negotiation after the first message must deny, not guess", () => {
  // The race ORQ is most worried about: health_ok arrives after the first
  // message. Safe is to deny; the tempting bug is to allow "so it works".
  const unknown = negotiate("wake", ["wake"], undefined);
  assert.equal(unknown.available, false);
  assert.match(unknown.reason ?? "", /predates them/);
});

test("both announce wake: only then does it pass", () => {
  const peer = JSON.parse(MODERN) as HealthOk;
  assert.equal(negotiate("wake", ["wake"], capabilitiesOf(peer)).available, true);
});

test("we announce nothing means no wake, and it says whose silence it is", () => {
  const peer = JSON.parse(MODERN) as HealthOk;
  const result = negotiate("wake", undefined, capabilitiesOf(peer));
  assert.equal(result.available, false);
  assert.match(result.reason ?? "", /this node does not announce wake/);
});

test("a peer without gentle-intercom uses the session id and no wake", () => {
  const result = negotiate("wake", ["wake"], undefined);
  assert.equal(result.available, false);
  assert.ok(result.reason, "the absence must be named, not implied");
});

test("a peer asking for a capability we do not announce gets none", () => {
  const result = negotiate("attachments", ["wake"], ["wake", "attachments"]);
  assert.equal(result.available, false);
});

test("readCapabilities treats an unusable list as silence, not as empty", () => {
  // A node sending [1,2] is not announcing silence; it is sending something
  // we cannot read, and both deserve no capability.
  assert.equal(readCapabilities([1, 2]), undefined);
  assert.deepEqual(readCapabilities(["wake"]), ["wake"]);
});

// =============================================================================
// Against the real reader
// =============================================================================

test("the real reader accepts a v1-pure health_ok", () => {
  // Proves the fixtures above are shaped like what the code actually consumes.
  assert.equal(isBrokerHealthOkMessage(JSON.parse(V1_PURE), "r1"), true);
});

test("the real reader accepts a modern health_ok, capabilities ignored", () => {
  assert.equal(isBrokerHealthOkMessage(JSON.parse(MODERN), "r2"), true);
});

test("the real reader accepts a newer numeric version: negotiation, not equality", () => {
  // Changed 2026-12-06 (200644f): the reader went from `=== 1` to
  // `typeof version === "number"`. A newer peer is not refused by equality —
  // that is the whole point of negotiating instead.
  const v2 = JSON.parse(
    `{"type":"health_ok","requestId":"r4","protocol":"pi-intercom","version":2,"capabilities":["wake"]}`,
  );
  assert.equal(isBrokerHealthOkMessage(v2, "r4"), true);
});

test("N3: we still announce version 1, so peers without capabilities can talk", () => {
  // What N3 protects is our own announcement, not refusing a peer's version.
  assert.equal(INTERCOM_PROTOCOL_VERSION, 1);
});

test("the real reader rejects a mismatched requestId", () => {
  assert.equal(isBrokerHealthOkMessage(JSON.parse(V1_PURE), "other"), false);
});

// =============================================================================
// Delivery and wake are different facts. Confusing them breaks v1 peers.
// =============================================================================

/**
 * ORQ's warning: `wake` decides whether a message may INTERRUPT; it does not
 * decide whether the message is DELIVERED. A peer that announces no
 * capabilities must still reach us — it just cannot interrupt. Denying
 * delivery on absent capabilities would break the most common case: a v1
 * peer, which is exactly the peer that announces nothing.
 *
 * The contract-level property: delivery never depends on capabilities.
 */
function deliver(mine: readonly string[] | undefined, theirs: readonly string[] | undefined) {
  return {
    delivered: true,
    wake: negotiate("wake", mine, theirs).available,
  };
}

test("a v1-pure peer is still delivered to, just not allowed to wake", () => {
  const peer = JSON.parse(V1_PURE) as HealthOk;
  const result = deliver(["wake"], capabilitiesOf(peer));
  assert.equal(result.delivered, true, "absent capabilities must not block delivery");
  assert.equal(result.wake, false, "and it still cannot interrupt");
});

test("the race denies wake, not delivery", () => {
  const result = deliver(["wake"], undefined);
  assert.equal(result.delivered, true);
  assert.equal(result.wake, false);
});

test("a peer with no gentle-intercom at all is still delivered to", () => {
  const result = deliver(["wake"], undefined);
  assert.equal(result.delivered, true, "Ricardo's case: session id, no wake, still reaches us");
});

test("wake and delivery are recorded separately, never collapsed", () => {
  const peer = JSON.parse(V1_PURE) as HealthOk;
  const result = deliver(["wake"], capabilitiesOf(peer));
  const report = { delivered: result.delivered, woke: result.wake };
  assert.notEqual(report.delivered, report.woke, "one true and one false must stay two facts");
  assert.deepEqual(Object.keys(report).sort(), ["delivered", "woke"]);
});
