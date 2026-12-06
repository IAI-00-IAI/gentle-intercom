import test from "node:test";
import assert from "node:assert/strict";

/**
 * Capability negotiation, exercised from the JSON two different vintages
 * actually put on the wire.
 *
 * The fixtures below are literal JSON, copied from the contract in
 * docs/negotiation-and-wake.md, NOT produced by a constructor in this repo.
 * A fixture built by the same function as the reader certifies the reader
 * against itself, which is how a test can pass against a field that exists
 * nowhere.
 */

type Caps = readonly string[] | undefined;

interface HealthOk {
  type: "health_ok";
  requestId: string;
  protocol: string;
  version: number;
  capabilities?: readonly string[];
}

/**
 * N2: an absent `capabilities` means "version 1, no capabilities".
 * Not "unknown, try anyway" — that is the silent failure the contract forbids.
 */
function capabilitiesOf(peer: HealthOk): Caps {
  return peer.capabilities;
}

/** N4: a capability is usable only when both sides announce it. */
function negotiate(
  mine: Caps,
  theirs: Caps,
): { wake: boolean; reason?: string } {
  if (theirs === undefined) {
    return {
      wake: false,
      reason: "the peer announces no capabilities; it predates them",
    };
  }
  if (mine === undefined) {
    return { wake: false, reason: "we announce no capabilities" };
  }
  if (!mine.includes("wake") || !theirs.includes("wake")) {
    return { wake: false, reason: "both sides must announce wake" };
  }
  return { wake: true };
}

// The literal JSON a v1-pure broker sends: no capabilities field at all.
const V1_PURE = `{"type":"health_ok","requestId":"r1","protocol":"pi-intercom","version":1}`;

// The literal JSON a modern broker sends.
const MODERN = `{"type":"health_ok","requestId":"r2","protocol":"pi-intercom","version":1,"capabilities":["wake","attachments"]}`;

test("case 1: a v1-pure broker makes the client report silence, not guess", () => {
  const peer = JSON.parse(V1_PURE) as HealthOk;
  assert.equal(capabilitiesOf(peer), undefined);
  const result = negotiate(["wake"], capabilitiesOf(peer));
  assert.equal(result.wake, false);
  assert.match(result.reason ?? "", /the peer announces no capabilities/);
});

test("case 2: an announcement that lies is not detected here", () => {
  // Contract: "today nothing checks it: it announces and is believed."
  // Pinning that as a known gap rather than pretending it is handled.
  const liar = JSON.parse(
    `{"type":"health_ok","requestId":"r3","protocol":"pi-intercom","version":1,"capabilities":["wake"]}`,
  ) as HealthOk;
  const result = negotiate(["wake"], capabilitiesOf(liar));
  assert.equal(result.wake, true, "a claim is believed — W2 says a claim is not a proof");
});

test("case 3: absent-for-age and absent-for-deletion are the same JSON", () => {
  const byAge = JSON.parse(V1_PURE) as HealthOk;
  const byDeletion = JSON.parse(V1_PURE) as HealthOk;
  assert.deepEqual(capabilitiesOf(byAge), capabilitiesOf(byDeletion));
  assert.equal(
    negotiatedDecision(byAge, byDeletion),
    "indistinguishable",
    "the contract has no way to tell them apart, and this records that",
  );
});

function negotiatedDecision(a: HealthOk, b: HealthOk): string {
  return JSON.stringify(a.capabilities) === JSON.stringify(b.capabilities)
    ? "indistinguishable"
    : "different";
}

test("case 4: negotiation after the first message must deny, not guess", () => {
  // The race ORQ is most worried about: health_ok arrives after the first
  // message. Safe is to deny; the tempting bug is to allow "so it works".
  const unknown = negotiate(["wake"], undefined);
  assert.equal(unknown.wake, false);
  assert.match(unknown.reason ?? "", /predates them/);
});

test("both announce wake: only then does it pass", () => {
  const peer = JSON.parse(MODERN) as HealthOk;
  assert.equal(negotiate(["wake"], capabilitiesOf(peer)).wake, true);
});

test("we announce nothing means no wake, and it says whose silence it is", () => {
  const peer = JSON.parse(MODERN) as HealthOk;
  const result = negotiate(undefined, capabilitiesOf(peer));
  assert.equal(result.wake, false);
  assert.match(result.reason ?? "", /we announce no capabilities/);
});

test("a peer without gentle-intercom uses the session id and no wake", () => {
  // Ricardo's case: no intercom on the other side at all.
  const result = negotiate(["wake"], undefined);
  assert.equal(result.wake, false);
  assert.ok(result.reason, "the absence must be named, not implied");
});

// =============================================================================
// Against the real reader, not a reimplementation of it.
// =============================================================================

import { isBrokerHealthOkMessage } from "./spawn.ts";

test("the real reader accepts a v1-pure health_ok", () => {
  // Proves the fixtures above are shaped like what the code actually consumes.
  assert.equal(isBrokerHealthOkMessage(JSON.parse(V1_PURE), "r1"), true);
});

test("the real reader accepts a modern health_ok, capabilities ignored", () => {
  // Today equality is all it checks; a new field must not make it refuse.
  assert.equal(isBrokerHealthOkMessage(JSON.parse(MODERN), "r2"), true);
});

test("the real reader rejects a wrong version, so N3 matters", () => {
  const v2 = JSON.parse(
    `{"type":"health_ok","requestId":"r4","protocol":"pi-intercom","version":2,"capabilities":["wake"]}`,
  );
  assert.equal(isBrokerHealthOkMessage(v2, "r4"), false);
});

test("the real reader rejects a mismatched requestId", () => {
  assert.equal(isBrokerHealthOkMessage(JSON.parse(V1_PURE), "other"), false);
});
